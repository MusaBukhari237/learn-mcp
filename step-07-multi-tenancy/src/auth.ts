import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { getOAuthProviderState } from "@better-auth/oauth-provider";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { D1Dialect } from "kysely-d1";
import { fetchClientMetadataResource, isClientMetadataUrl } from "./client-metadata";
import { readCompany } from "./company-selection";
import { getPrincipal, type Principal } from "./tenant";

export const authBasePath = "/api/auth";

const publicAuthPaths = new Set([
  "/sign-up/email", "/sign-in/email", "/sign-out",
  "/oauth2/authorize", "/oauth2/continue", "/oauth2/consent",
  "/oauth2/register", "/oauth2/token", "/oauth2/revoke", "/oauth2/introspect",
  "/oauth2/userinfo", "/oauth2/end-session", "/oauth2/end-session/confirm", "/jwks",
].map((path) => authBasePath + path));

export function isPublicAuthPath(path: string) {
  return publicAuthPaths.has(path);
}
export const salesScope = "mcp:sales";

type FindMembership = (userId: string, orgId: string) => Promise<Principal | null>;
/** Where passwords are hashed. The Worker passes password-hasher.ts; without it Better Auth hashes in place. */
type Passwords = NonNullable<NonNullable<BetterAuthOptions["emailAndPassword"]>["password"]>;
type FindCompany = (sessionId: string, query: string) => Promise<string | null>;

export function configuredOrigin(value: string | undefined) {
  if (!value) throw new Error("BETTER_AUTH_URL is required.");
  const url = new URL(value);
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
      || url.href !== `${url.origin}/`) {
    throw new Error("BETTER_AUTH_URL must be the Worker origin.");
  }
  return url.origin;
}

export function buildAuth(
  database: BetterAuthOptions["database"],
  origin: string,
  secret: string,
  findMembership: FindMembership,
  findCompany: FindCompany,
  passwords?: Passwords,
) {
  const resource = `${origin}/mcp`;
  async function selectedCompany(sessionId: string, userId: string) {
    const query = (await getOAuthProviderState())?.query;
    if (!query) return null;
    const orgId = await findCompany(sessionId, query);
    return orgId && await findMembership(userId, orgId) ? orgId : null;
  }

  return betterAuth({
    database,
    baseURL: origin,
    basePath: authBasePath,
    secret,
    trustedOrigins: [origin],
    disabledPaths: ["/token"],
    hooks: {
      before: createAuthMiddleware(async ({ path, body }) => {
        if (path !== "/oauth2/register") return;
        // DCR remains available for clients that have not moved to CIMD.
        // Only CIMD has a controlled transport for client-supplied outbound HTTP.
        if (["backchannel_logout_uri", "backchannel_logout_session_required", "jwks_uri"]
          .some((field) => body?.[field] !== undefined)) {
          throw new APIError("BAD_REQUEST", {
            error: "invalid_client_metadata",
            error_description: "Dynamic registration does not support metadata that requires outbound HTTP.",
          });
        }
      }),
    },
    emailAndPassword: { enabled: true, minPasswordLength: 12, password: passwords },
    session: { cookieCache: { enabled: false } },
    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    plugins: [
      organization({
        allowUserToCreateOrganization: false,
        requireEmailVerificationOnInvitation: true,
      }),
      jwt({ disableSettingJwtHeader: true, jwt: { issuer: origin } }),
      mcp({
        resource,
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: ["openid", "profile", "offline_access", salesScope],
        grantTypes: ["authorization_code", "refresh_token"],
        accessTokenExpiresIn: 600,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, user, isContinuation }) =>
            !isContinuation || !await selectedCompany(session.id, user.id),
          consentReferenceId: async ({ session, user }) => {
            const orgId = await selectedCompany(session.id, user.id);
            if (!orgId) {
              throw new APIError("FORBIDDEN", { message: "Choose a company you currently belong to." });
            }
            return orgId;
          },
        },
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !await findMembership(user.id, referenceId)) {
            throw new APIError("FORBIDDEN", { message: "Your company membership is no longer active." });
          }
          return { stockroom_org_id: referenceId };
        },
      }),
      cimd({
        metadataProfile: "mcp-2026-07-28",
        fetchClientMetadataResource,
        isMetadataDocumentUrlAllowed: isClientMetadataUrl,
      }),
    ],
  });
}

export function createAuth(db: D1Database, origin: string, secret: string | undefined, passwords?: Passwords) {
  if (!secret || secret.length < 32 || secret.startsWith("replace-me")) {
    throw new Error("Set BETTER_AUTH_SECRET to a randomly generated value of at least 32 characters.");
  }
  return buildAuth(
    { dialect: new D1Dialect({ database: db }), type: "sqlite" },
    origin,
    secret,
    (userId, orgId) => getPrincipal(db, userId, orgId),
    (sessionId, query) => readCompany(db, sessionId, query),
    passwords,
  );
}

export type Auth = ReturnType<typeof createAuth>;
