// The access token is checked twice. @better-auth/mcp verifies the signature, the issuer, the audience and the
// scopes before our code runs. This is the second, independent check, run on the verified claims, so the rule
// "a token is for this server only" does not depend on one library behaving. It also writes the rule down.

export interface TokenClaims {
  iss?: unknown; aud?: unknown; sub?: unknown; azp?: unknown; exp?: unknown; stockroom_org_id?: unknown; scope?: unknown;
}

export type TokenProblem = "issuer" | "audience" | "expired" | "subject" | "client" | "company";

/** The audience may be one string or a list. It must name this server's MCP address, exactly. */
export function audienceIncludes(aud: unknown, resource: string) {
  return typeof aud === "string" ? aud === resource : Array.isArray(aud) && aud.includes(resource);
}

export function checkClaims(claims: TokenClaims, expected: { issuer: string; resource: string; nowSeconds: number }): TokenProblem | null {
  if (claims.iss !== expected.issuer) return "issuer";
  if (!audienceIncludes(claims.aud, expected.resource)) return "audience";
  if (typeof claims.exp !== "number" || claims.exp <= expected.nowSeconds) return "expired";
  if (typeof claims.sub !== "string" || claims.sub === "") return "subject";
  if (typeof claims.azp !== "string" || claims.azp === "") return "client";
  if (typeof claims.stockroom_org_id !== "string" || claims.stockroom_org_id === "") return "company";
  return null;
}

/** An invalid token is a 401 with the standard challenge. It never says which check failed. */
export function invalidTokenResponse(resourceMetadataUrl: string) {
  return new Response("The access token is not valid for this server.", {
    status: 401,
    headers: {
      "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${resourceMetadataUrl}"`,
      "Cache-Control": "no-store",
    },
  });
}

/** A token that is genuine but lacks a scope is a 403 that names the scopes to ask for (RFC 6750). */
export function insufficientScopeResponse(scopes: readonly string[], resourceMetadataUrl: string) {
  return new Response("The access token does not carry the scope this request needs.", {
    status: 403,
    headers: {
      "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${scopes.join(" ")}", resource_metadata="${resourceMetadataUrl}"`,
      "Cache-Control": "no-store",
    },
  });
}
