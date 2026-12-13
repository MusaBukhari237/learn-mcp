const claude = "https://claude.ai";
const chatgpt = "https://chatgpt.com";

export function isClientMetadataUrl(url: string) {
  const target = new URL(url);
  if (target.protocol !== "https:" || target.search || target.hash || target.username || target.password) return false;
  if (target.origin === claude) {
    return /^\/oauth\/mcp-oauth-client-metadata(?:\/confidential_client)?$/.test(target.pathname);
  }
  return target.origin === chatgpt
    && /^\/oauth\/(?:[A-Za-z0-9_-]{1,128}\/)?client\.json$/.test(target.pathname);
}

function isKnownClientKeySet(url: string) {
  const target = new URL(url);
  if (target.protocol !== "https:" || target.search || target.hash || target.username || target.password) return false;
  return (target.origin === chatgpt && target.pathname === "/oauth/jwks.json")
    || (target.origin === claude && target.pathname === "/v1/mcp/jwks");
}

const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const maxResponseBytes = 64 * 1024;
const fetchTimeoutMs = 5_000;

export async function fetchClientMetadataResource(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  // The exact public origins exclude IP literals (including private, local and
  // link-local addresses) and arbitrary DNS names. Redirects never expand that list.
  if (!isClientMetadataUrl(url) && !isKnownClientKeySet(url)) {
    throw new Error("Client metadata URL is outside the supported endpoints.");
  }
  const timeout = AbortSignal.timeout(fetchTimeoutMs);
  const caller = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
  const response = await fetch(input, { ...init, redirect: "manual", signal });
  if (redirectStatuses.has(response.status)) {
    await response.body?.cancel();
    throw new Error("Client metadata redirects are disabled.");
  }
  if (Number(response.headers.get("content-length")) > maxResponseBytes) {
    await response.body?.cancel();
    throw new Error("Client metadata response is too large.");
  }
  if (!response.body) return response;

  // Read with a cap even if the upstream sends no length or compresses the body.
  const reader = response.body.getReader();
  const cancelRead = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancelRead, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    signal.throwIfAborted();
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponseBytes) throw new Error("Client metadata response is too large.");
      chunks.push(value);
    }
  } catch (error) {
    cancelRead();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancelRead);
    reader.releaseLock();
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
