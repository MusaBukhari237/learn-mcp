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
  const response = await fetch(input, { ...init, redirect: "manual" });
  if (redirectStatuses.has(response.status)) {
    await response.body?.cancel();
    throw new Error("Client metadata redirects are disabled.");
  }
  return response;
}
