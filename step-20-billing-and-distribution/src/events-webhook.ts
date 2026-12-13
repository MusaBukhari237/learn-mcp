import type { FailureCategory } from "./company-events-core";
import type { EventName } from "./events-contracts";
import { checkPublicHttpsUrl, UnsafeUrlError } from "./url-safety";

// Everything about talking to a client's webhook: which URLs we will call at all, the Standard Webhooks
// signature, and one POST that follows no redirect and gives up after a few seconds. The checks are our own;
// they do not rely on the platform refusing to reach an internal address.

export class CallbackUrlError extends UnsafeUrlError {}

/** A webhook callback must be https on the standard port, with no credentials, naming a public host (see url-safety.ts). */
export function checkCallbackUrl(raw: string): URL {
  try {
    return checkPublicHttpsUrl(raw, { url: "callback URL", host: "callback host" });
  } catch (error) {
    throw error instanceof UnsafeUrlError ? new CallbackUrlError(error.message) : error;
  }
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
