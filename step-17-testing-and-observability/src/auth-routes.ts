import { z } from "zod";
import { authBasePath } from "./auth";
import { allScopes } from "./scopes";

// Better Auth registers about ninety HTTP endpoints. This server needs a dozen of them: the sign-in page, the OAuth
// flow and its key set. Everything else (the organization API, social sign-in, session and account management, the
// OAuth admin endpoints) stays reachable from our own code, and is not reachable from the internet. That closes
// the roster endpoint that lists every member's email to an ordinary member, the endpoint that tells a real
// company from a missing one, and the raw invitation endpoints, which bypass the role and verification rules in
// invitations.ts. Company and member operations go through our tools, which check the role on every call.

type Method = "GET" | "POST";
const exposed: Array<{ methods: readonly Method[]; path: string }> = [
  // The sign-in page posts to these two.
  { methods: ["POST"], path: "/sign-up/email" },
  { methods: ["POST"], path: "/sign-in/email" },
  // The OAuth 2.1 flow the connectors use.
  { methods: ["GET", "POST"], path: "/oauth2/authorize" },
  { methods: ["POST"], path: "/oauth2/continue" },
  { methods: ["POST"], path: "/oauth2/consent" },
  { methods: ["POST"], path: "/oauth2/token" },
  { methods: ["POST"], path: "/oauth2/register" },
  { methods: ["POST"], path: "/oauth2/revoke" },
  { methods: ["POST"], path: "/oauth2/introspect" },
  { methods: ["GET", "POST"], path: "/oauth2/userinfo" },
  { methods: ["GET", "POST"], path: "/oauth2/end-session" },
  { methods: ["POST"], path: "/oauth2/end-session/confirm" },
  // Servers that verify our tokens read the public keys here.
  { methods: ["GET"], path: "/jwks" },
  { methods: ["GET"], path: "/error" },
];

/** Is this request one of the few auth endpoints that may be reached over HTTP? */
export function isExposedAuthRoute(method: string, pathname: string) {
  if (!pathname.startsWith(`${authBasePath}/`)) return false;
  const route = pathname.slice(authBasePath.length).replace(/\/$/, "");
  return exposed.some((entry) => entry.path === route && (entry.methods as readonly string[]).includes(method));
}

export const registrationPath = `${authBasePath}/oauth2/register`;

// ---- Dynamic client registration -------------------------------------------------------------------------------
// A client that registers itself tells us where to send the person back (redirect_uris), and may name other URLs the
// OAuth provider would call itself (a back-channel logout URL, a key set URL). Those are server-side requests to an
// address a stranger chose, so they are not accepted: registration takes only the fields a connector needs, and the
// redirect addresses must be https, or loopback for an app on the person's own computer.

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isAllowedRedirectUri(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.username || url.password || url.hash) return false;
  // A real connector is reached by name. A bare IP address (any spelling the URL parser turns into one) never is.
  if (url.protocol === "https:") return url.hostname.includes(".") && !loopback.has(url.hostname) && !/^\d+(\.\d+){3}$/.test(url.hostname) && !url.hostname.startsWith("[");
  return url.protocol === "http:" && loopback.has(url.hostname);
}

const knownScopes = new Set<string>(["openid", "profile", "email", "offline_access", ...allScopes]);
const displayUrl = z.url({ protocol: /^https$/ }).max(500);

export const registrationRequest = z.object({
  client_name: z.string().trim().min(1).max(100).optional(),
  redirect_uris: z.array(z.string().max(500).refine(isAllowedRedirectUri, "redirect_uris must be https, or http on localhost"))
    .min(1).max(5),
  // Only public clients with PKCE: a connector has no secret to keep.
  token_endpoint_auth_method: z.literal("none").optional(),
  grant_types: z.array(z.enum(["authorization_code", "refresh_token"])).max(2).optional(),
  response_types: z.array(z.literal("code")).max(1).optional(),
  scope: z.string().max(300).refine((value) => value.split(/\s+/).every((scope) => knownScopes.has(scope)), "unknown scope").optional(),
  application_type: z.enum(["web", "native"]).optional(),
  // Shown to people, never fetched by the server.
  client_uri: displayUrl.optional(),
  logo_uri: displayUrl.optional(),
  tos_uri: displayUrl.optional(),
  policy_uri: displayUrl.optional(),
});

/**
 * Fields that make the provider call an address the client chose, or that weaken how the client signs in. A request
 * that names any of them is refused, not trimmed: a client that asks for them wants something we do not offer.
 */
export const refusedRegistrationFields = [
  "backchannel_logout_uri", "backchannel_logout_session_required", "frontchannel_logout_uri", "jwks_uri", "jwks",
  "sector_identifier_uri", "request_uris", "initiate_login_uri", "post_logout_redirect_uris", "software_statement",
  "client_secret", "client_secret_expires_at", "client_id", "skip_consent", "require_pkce", "dpop_bound_access_tokens",
] as const;

const maxRegistrationBytes = 8 * 1024;

/**
 * Checks a registration before the provider sees it. Returns the 400 answer RFC 7591 asks for, or the request to
 * pass on: rebuilt from the accepted fields only, so a field we did not look at never reaches the provider.
 */
export async function checkRegistration(request: Request): Promise<{ refused: Response } | { request: Request }> {
  const refuse = (description: string) => ({
    refused: Response.json({ error: "invalid_client_metadata", error_description: description }, {
      status: 400, headers: { "Cache-Control": "no-store" },
    }),
  });
  const text = await request.clone().text();
  if (text.length > maxRegistrationBytes) return refuse("The registration request is too large.");
  let body: unknown;
  try { body = JSON.parse(text); } catch { return refuse("The registration request is not JSON."); }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return refuse("The registration request must be a JSON object.");
  const named = refusedRegistrationFields.filter((field) => Object.hasOwn(body as object, field));
  if (named.length > 0) return refuse(`Registration refused: ${named.join(", ")} is not accepted by this server.`);
  const parsed = registrationRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Name the field, not the value: the value is what an attacker chose.
    return refuse(`Registration refused: ${issue?.path.join(".") || "the request"}: ${issue?.message ?? "invalid"}.`);
  }
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  return { request: new Request(request.url, { method: "POST", headers, body: JSON.stringify(parsed.data) }) };
}
