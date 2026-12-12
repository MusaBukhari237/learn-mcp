import type { FailureCategory } from "./company-events-core";
import type { EventName } from "./events-contracts";

// Everything about talking to a client's webhook: which URLs we will call at all, the Standard Webhooks
// signature, and one POST that follows no redirect and gives up after a few seconds. The checks are our own;
// they do not rely on the platform refusing to reach an internal address.

export class CallbackUrlError extends Error {}

const blockedSuffixes = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp", ".localdomain", ".test", ".invalid", ".example"];

/** Is this dotted IPv4 address a public one? Refuses every range the IANA special-purpose registry reserves. */
function publicIpv4(octets: number[]) {
  const [a, b, c] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, and the cloud metadata address
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

/** Only global unicast addresses (2000::/3) outside the documentation, Teredo, 6to4 and benchmarking ranges. */
function publicIpv6(address: string) {
  const groups = address.replace(/^\[|\]$/g, "").split(":");
  if (groups.length < 3 || groups.some((group) => !/^[0-9a-f]{0,4}$/i.test(group))) return false;
  const first = parseInt(groups[0] || "0", 16);
  const second = parseInt(groups[1] || "0", 16);
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && (second === 0x0db8 || second === 0x0000 || (second >= 0x0010 && second <= 0x002f))) return false;
  if (first === 0x2002) return false;
  return true;
}

/**
 * The callback must be https on the standard port, with no credentials, naming a public host. A hostname must
 * have a dot and a real top-level name, and an IP address must be a public one in any spelling (the URL parser
 * turns 2130706433 and 0x7f.1 into 127.0.0.1 before we look).
 */
export function checkCallbackUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new CallbackUrlError("The callback URL is not a valid URL."); }
  if (url.protocol !== "https:") throw new CallbackUrlError("The callback URL must use https.");
  if (url.username || url.password) throw new CallbackUrlError("The callback URL must not contain a user name or password.");
  if (url.port !== "" && url.port !== "443") throw new CallbackUrlError("The callback URL must use the standard https port.");
  if (url.hash) throw new CallbackUrlError("The callback URL must not have a fragment.");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.includes(":")) {
    if (!publicIpv6(host)) throw new CallbackUrlError("The callback host must be a public address.");
  } else if (/^\d+(\.\d+){3}$/.test(host)) {
    if (!publicIpv4(host.split(".").map(Number))) throw new CallbackUrlError("The callback host must be a public address.");
  } else {
    const tld = host.split(".").at(-1) ?? "";
    if (!host.includes(".") || host === "localhost" || blockedSuffixes.some((suffix) => host.endsWith(suffix)) || !/^[a-z]{2,}$|^xn--[a-z0-9-]+$/.test(tld)) {
      throw new CallbackUrlError("The callback host must be a public internet name.");
    }
  }
  return url;
}

const encoder = new TextEncoder();
const toBase64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const toHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** The Standard Webhooks signature: "v1," and base64 of HMAC-SHA256(secret, "<id>.<timestamp>.<body>"). */
export async function signWebhook(secret: string, id: string, timestampSeconds: number, body: string) {
  const key = await crypto.subtle.importKey("raw", fromBase64(secret.replace(/^whsec_/, "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `v1,${toBase64(await crypto.subtle.sign("HMAC", key, encoder.encode(`${id}.${timestampSeconds}.${body}`)))}`;
}

/** A routing handle that is the same for the same (user, URL, event, arguments), and means nothing to anyone else. */
export async function subscriptionId(userId: string, url: string, name: EventName, args: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode([userId, url, name, args].join("\n")));
  return `sub_${toHex(digest).slice(0, 16)}`;
}

/** One message ID for one event on one subscription, the same on every retry, so a receiver can drop a repeat. */
export async function messageId(subscription: string, eventId: string) {
  return `msg_${toHex(await crypto.subtle.digest("SHA-256", encoder.encode(`${subscription}.${eventId}`))).slice(0, 32)}`;
}

/** Compares two strings in time that depends only on their length. */
export function safeEqual(a: string, b: string) {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let difference = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) difference |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return difference === 0;
}

export type PostResult = { ok: true; body: string } | { ok: false; category: FailureCategory };
type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/**
 * One signed POST. A redirect is a failure, not something to follow: the first address was the only one checked.
 * The answer is read up to a few kilobytes, because it is only used to check a challenge.
 */
export async function postSigned(
  fetcher: Fetcher,
  input: { url: string; secret: string; messageId: string; subscriptionId: string; body: string; now: number; timeoutMs?: number },
): Promise<PostResult> {
  const timestamp = Math.floor(input.now / 1000);
  let response: Response;
  try {
    response = await fetcher(input.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeoutMs ?? 5000),
      headers: {
        "content-type": "application/json",
        "webhook-id": input.messageId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signWebhook(input.secret, input.messageId, timestamp, input.body),
        "x-mcp-subscription-id": input.subscriptionId,
      },
      body: input.body,
    });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    return { ok: false, category: name === "TimeoutError" || name === "AbortError" ? "timeout" : "connection_refused" };
  }
  if (response.status >= 200 && response.status < 300) {
    const text = (await response.text().catch(() => "")).slice(0, 4096);
    return { ok: true, body: text };
  }
  await response.body?.cancel().catch(() => undefined);
  return { ok: false, category: response.status >= 500 ? "http_5xx" : "http_4xx" };
}
