import { describe, expect, it } from "vitest";
import { checkRegistration, isAllowedRedirectUri, isExposedAuthRoute, refusedRegistrationFields } from "../../src/auth-routes";
import { accessOf, allScopes, hasScopes, scopesNeeded, toolAccess } from "../../src/scopes";
import { audienceIncludes, checkClaims, insufficientScopeResponse, invalidTokenResponse } from "../../src/token-checks";
import { checkPublicHttpsUrl, UnsafeUrlError } from "../../src/url-safety";
import { checkCallbackUrl } from "../../src/events-webhook";
import { UserStateCore } from "../../src/user-state-core";
import { MapKv } from "../user-state-fixture";
import { confirmations } from "../../src/confirm";

describe("url-safety: the server only calls public https addresses", () => {
  const blocked = [
    "http://example.com/hook", "https://localhost/hook", "https://localhost./hook", "https://app.localhost/hook", "https://127.0.0.1/hook",
    "https://127.1/hook", "https://2130706433/hook", "https://0x7f.0.0.1/hook", "https://0177.0.0.1/hook", "https://10.0.0.1/hook",
    "https://172.16.5.4/hook", "https://192.168.1.1/hook", "https://169.254.169.254/latest/meta-data", "https://100.64.0.1/hook",
    "https://0.0.0.0/hook", "https://224.0.0.1/hook", "https://[::1]/hook", "https://[::ffff:127.0.0.1]/hook", "https://[fe80::1]/hook",
    "https://[fd00::1]/hook", "https://[2001:db8::1]/hook", "https://metadata.google.internal/x", "https://printer.local/x", "https://db.corp/x",
    "https://hook.example.com:8443/x", "https://user:pass@hook.example.com/x", "https://hook.example.com/x#frag", "https://singlelabel/x",
    "ftp://hook.example.com/x", "javascript:alert(1)", "not a url", "", "https://hook.example.com.localhost/x", "https://hook.invalid/x",
  ];
  const allowed = ["https://hooks.example.com/in", "https://hook.acme.io/path?x=1", "https://[2606:4700:4700::1111]/x", "https://8.8.8.8/x", "https://xn--bcher-kva.example.org/x"];

  it.each(blocked)("blocks %s", (url) => {
    expect(() => checkPublicHttpsUrl(url), url).toThrow(UnsafeUrlError);
  });
  it.each(allowed)("allows %s", (url) => {
    expect(checkPublicHttpsUrl(url).protocol).toBe("https:");
  });
  it("keeps the webhook wording for callbacks", () => {
    expect(() => checkCallbackUrl("http://hook.acme.io/x")).toThrow("The callback URL must use https.");
    expect(() => checkCallbackUrl("https://10.0.0.1/x")).toThrow("The callback host must be a public address.");
  });
});

describe("token checks", () => {
  const issuer = "https://s.example.workers.dev";
  const resource = `${issuer}/mcp`;
  const good = { iss: issuer, aud: resource, sub: "u1", azp: "client", stockroom_org_id: "org-1", exp: 2_000_000_100 };
  const check = (claims: object) => checkClaims({ ...good, ...claims }, { issuer, resource, nowSeconds: 2_000_000_000 });

  it("accepts a token for this server, as a string or a list audience", () => {
    expect(check({})).toBeNull();
    expect(check({ aud: [resource, "https://other.example/mcp"] })).toBeNull();
  });
  it.each([
    ["issuer", { iss: "https://evil.example" }], ["audience", { aud: `${issuer}/billing` }], ["audience", { aud: issuer }], ["audience", { aud: undefined }],
    ["audience", { aud: [`${resource}/x`] }], ["audience", { aud: [] }], ["expired", { exp: 1_999_999_999 }], ["expired", { exp: undefined }],
    ["expired", { exp: "2000000100" }], ["subject", { sub: "" }], ["client", { azp: undefined }], ["company", { stockroom_org_id: "" }],
  ])("names the %s problem", (problem, claims) => {
    expect(check(claims)).toBe(problem);
  });
  it("matches the audience exactly, never by prefix", () => {
    expect(audienceIncludes(`${resource}/`, resource)).toBe(false);
    expect(audienceIncludes(resource.toUpperCase(), resource)).toBe(false);
  });
  it("answers 401 for an invalid token and 403 for a missing scope, each with the standard challenge", () => {
    const invalid = invalidTokenResponse("https://s.example/.well-known/oauth-protected-resource/mcp");
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("www-authenticate")).toContain('error="invalid_token"');
    const forbidden = insufficientScopeResponse(["mcp:sales:write"], "https://s.example/.well-known/oauth-protected-resource/mcp");
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
    expect(forbidden.headers.get("www-authenticate")).toContain('scope="mcp:sales:write"');
  });
});

describe("scopes", () => {
  it("gives every level its scope, the base scope always included", () => {
    expect(scopesNeeded("read")).toEqual(["mcp:sales"]);
    expect(scopesNeeded("write")).toEqual(["mcp:sales", "mcp:sales:write"]);
    expect(scopesNeeded("admin")).toEqual(["mcp:sales", "mcp:admin"]);
    expect(hasScopes(["mcp:sales"], "read")).toBe(true);
    expect(hasScopes(["mcp:sales"], "write")).toBe(false);
    expect(hasScopes(["mcp:sales:write"], "write")).toBe(false); // the base scope is needed too
    expect(hasScopes([...allScopes], "admin")).toBe(true);
  });
  it("knows only the tools it lists, and cannot be fooled by an object's own property names", () => {
    expect(accessOf("list_orders")).toBe("read");
    expect(accessOf("create_order")).toBe("write");
    expect(accessOf("remove_member")).toBe("admin");
    for (const name of ["", "toString", "__proto__", "constructor", "hasOwnProperty", "LIST_ORDERS", "list_orders "]) expect(accessOf(name), name).toBeUndefined();
  });
  it("has a confirmation for admin and write tools only, never for a read tool", () => {
    for (const name of Object.keys(confirmations)) expect(toolAccess[name as keyof typeof toolAccess], name).not.toBe("read");
  });
});

describe("the auth routes the internet may reach", () => {
  it.each([
    ["POST", "/api/auth/sign-in/email", true], ["POST", "/api/auth/sign-up/email", true], ["GET", "/api/auth/oauth2/authorize", true],
    ["POST", "/api/auth/oauth2/token", true], ["POST", "/api/auth/oauth2/register", true], ["GET", "/api/auth/jwks", true],
    ["POST", "/api/auth/oauth2/consent/", true],
    ["GET", "/api/auth/sign-in/email", false], ["GET", "/api/auth/oauth2/token", false], ["GET", "/api/auth/organization/list-members", false],
    ["POST", "/api/auth/organization/accept-invitation", false], ["POST", "/api/auth/update-user", false], ["GET", "/api/auth/list-sessions", false],
    ["POST", "/api/auth/oauth2/create-client", false], ["GET", "/api/auth/admin/oauth2/resources", false], ["GET", "/api/auth/token", false],
    ["GET", "/api/auth", false], ["POST", "/api/auth/", false], ["POST", "/api/auth/oauth2/token/../../organization/create", false],
    ["POST", "/api/auth/%6fauth2/token", false], ["POST", "/api/authx/oauth2/token", false], ["POST", "/other/api/auth/oauth2/token", false],
  ] as const)("%s %s -> %s", (method, path, exposed) => {
    expect(isExposedAuthRoute(method, path)).toBe(exposed);
  });
});

describe("registration", () => {
  it.each([
    ["https://claude.ai/api/mcp/auth_callback", true], ["https://chatgpt.com/connector_platform_oauth_redirect", true],
    ["http://localhost:8123/cb", true], ["http://127.0.0.1/cb", true], ["http://[::1]:7/cb", true],
    ["http://client.example/cb", false], ["https://localhost/cb", false], ["https://127.0.0.1/cb", false], ["https://[::1]/cb", false],
    ["https://client/cb", false], ["https://169.254.169.254/cb", false], ["https://10.0.0.1/cb", false], ["https://2130706433/cb", false], ["https://a.example/cb#x", false], ["https://u:p@a.example/cb", false], ["javascript:alert(1)", false],
    ["myapp://callback", false], ["", false], ["not a url", false],
  ])("redirect %s -> %s", (uri, allowed) => {
    expect(isAllowedRedirectUri(uri)).toBe(allowed);
  });

  const post = (body: unknown) => new Request("https://s.example/api/auth/oauth2/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  it("refuses every field that would make the provider call an address the client chose", async () => {
    for (const field of refusedRegistrationFields) {
      const checked = await checkRegistration(post({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], [field]: field.endsWith("uri") || field.endsWith("uris") ? "https://evil.example/x" : true }));
      expect("refused" in checked, field).toBe(true);
    }
  });
  it("rebuilds a good registration from the fields it accepts, dropping the rest", async () => {
    const checked = await checkRegistration(post({ client_name: "C", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], software_id: "x", contacts: ["a@b.c"], extra: { deep: true } }));
    expect("request" in checked).toBe(true);
    if ("request" in checked) expect(await checked.request.json()).toEqual({ client_name: "C", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  });
});

describe("nonces", () => {
  it("spends a nonce once, forgets it after it expires, and counts reads apart from writes", () => {
    const core = new UserStateCore(new MapKv());
    expect(core.useNonce(1_000, "n1")).toBe(true);
    expect(core.useNonce(1_001, "n1")).toBe(false);
    expect(core.useNonce(1_001, "n2")).toBe(true);
    expect(core.useNonce(1_000 + 7 * 60_000, "n1")).toBe(true); // long expired: the confirmation itself would be refused first
    for (let n = 0; n < 20; n++) expect(core.take(5_000).allowed).toBe(true);
    expect(core.take(5_000).allowed).toBe(false);
    expect(core.takeRead(5_000).allowed).toBe(true);
    for (let n = 0; n < 119; n++) core.takeRead(5_000);
    expect(core.takeRead(5_000).allowed).toBe(false);
  });
});
