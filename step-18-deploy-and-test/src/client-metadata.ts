import { checkPublicHttpsUrl } from "./url-safety";

const claude = "https://claude.ai";
const chatgpt = "https://chatgpt.com";

export function isClientMetadataUrl(url: string) {
  const target = new URL(url);
  if (target.search || target.hash || target.username || target.password) return false;
  if (target.origin === claude) {
    return /^\/oauth\/mcp-oauth-client-metadata(?:\/confidential_client)?$/.test(target.pathname);
  }
  return target.origin === chatgpt
    && /^\/oauth\/(?:[A-Za-z0-9_-]{1,128}\/)?client\.json$/.test(target.pathname);
}

function isKnownClientKeySet(url: string) {
  const target = new URL(url);
  if (target.search || target.hash || target.username || target.password) return false;
  return (target.origin === chatgpt && target.pathname === "/oauth/jwks.json")
    || (target.origin === claude && target.pathname === "/v1/mcp/jwks");
}

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

/** A client's metadata or key set is a small JSON document. Anything bigger is not one. */
export const maxMetadataBytes = 64 * 1024;
export const metadataTimeoutMs = 5_000;

/** Passes the body through, and fails the read the moment more than maxMetadataBytes have arrived. */
function limitBody(response: Response): Response {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxMetadataBytes) {
    void response.body?.cancel();
    throw new Error("Client metadata is larger than the limit.");
  }
  if (!response.body) return response;
  let seen = 0;
  const limited = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxMetadataBytes) controller.error(new Error("Client metadata is larger than the limit."));
      else controller.enqueue(chunk);
    },
  }));
  return new Response(limited, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/**
 * The only outbound request the OAuth provider makes on a client's behalf. It is limited to the known Claude and
 * ChatGPT endpoints, over https, to a public host, with no redirect followed, a time limit and a size limit.
 */
export async function fetchClientMetadataResource(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  // Workers cannot pin DNS for arbitrary URLs. Only the supported hosts' known
  // public metadata or key endpoints are reachable through this transport.
  if (!isClientMetadataUrl(url) && !isKnownClientKeySet(url)) {
    throw new Error("Client metadata URL is outside the supported endpoints.");
  }
  // Belt and braces: the allowlist above already names exact hosts, and this keeps it true if the list ever grows.
  checkPublicHttpsUrl(url, { url: "client metadata URL", host: "client metadata host" });
  const timeout = AbortSignal.timeout(metadataTimeoutMs);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const response = await fetch(input, { ...init, redirect: "manual", signal });
  if (redirectStatuses.has(response.status)) {
    await response.body?.cancel();
    throw new Error("Client metadata redirects are disabled.");
  }
  return limitBody(response);
}
