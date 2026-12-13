// What counts as a safe address for the server to call or to hand to a client. Used for webhook callbacks
// (step 15), client metadata and registration (OAuth), and anything else that makes the server fetch a URL.
// The checks are our own: they do not rely on the platform refusing to reach an internal address.

/** The wording of the refusals, so each caller can name its own thing ("callback URL", "client metadata URL"). */
export interface Words { url: string; host: string }

export class UnsafeUrlError extends Error {}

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
export function checkPublicHttpsUrl(raw: string, words: Words = { url: "URL", host: "host" }): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new UnsafeUrlError(`The ${words.url} is not a valid URL.`); }
  if (url.protocol !== "https:") throw new UnsafeUrlError(`The ${words.url} must use https.`);
  if (url.username || url.password) throw new UnsafeUrlError(`The ${words.url} must not contain a user name or password.`);
  if (url.port !== "" && url.port !== "443") throw new UnsafeUrlError(`The ${words.url} must use the standard https port.`);
  if (url.hash) throw new UnsafeUrlError(`The ${words.url} must not have a fragment.`);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.includes(":")) {
    if (!publicIpv6(host)) throw new UnsafeUrlError(`The ${words.host} must be a public address.`);
  } else if (/^\d+(\.\d+){3}$/.test(host)) {
    if (!publicIpv4(host.split(".").map(Number))) throw new UnsafeUrlError(`The ${words.host} must be a public address.`);
  } else {
    const tld = host.split(".").at(-1) ?? "";
    if (!host.includes(".") || host === "localhost" || blockedSuffixes.some((suffix) => host.endsWith(suffix)) || !/^[a-z]{2,}$|^xn--[a-z0-9-]+$/.test(tld)) {
      throw new UnsafeUrlError(`The ${words.host} must be a public internet name.`);
    }
  }
  return url;
}

