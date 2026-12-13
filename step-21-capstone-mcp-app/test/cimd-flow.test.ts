import { expect, it, vi } from "vitest";
import { connect, expectJson, origin, path, signup, tool, urlSafe } from "./auth-client";

it("completes PKCE and private-key token exchange for a discovered client", async () => {
  const chatgptOrigin = "https://chatgpt.com";
  const clientId = `${chatgptOrigin}/oauth/client.json`;
  const callbackUri = `${chatgptOrigin}/connector_platform_oauth_redirect`;
  const keyUri = `${chatgptOrigin}/oauth/jwks.json`;
  const kid = "stockroom-client-test";
  const key = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
  }, true, ["sign", "verify"]);
  if (!("publicKey" in key)) throw new Error("Expected an RSA key pair.");
  const publicKey = await crypto.subtle.exportKey("jwk", key.publicKey);

  const metadata = {
    client_id: clientId,
    client_name: "CIMD integration test",
    token_endpoint_auth_method: "private_key_jwt",
    redirect_uris: [callbackUri],
    grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
    response_types: ["code"],
    token_endpoint_auth_signing_alg: "RS256",
    jwks_uri: keyUri,
  };
  const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = { "cache-control": "max-age=300" };
    if (url === clientId) return Response.json(metadata, { headers });
    if (url === keyUri) {
      return Response.json({ keys: [{ ...publicKey, kid, use: "sig", alg: "RS256" }] }, { headers });
    }
    throw new Error("Unexpected outbound HTTP request.");
  });

  try {
    const account = await signup("CIMD User");
    const encode = (data: unknown) => urlSafe(new TextEncoder().encode(JSON.stringify(data)));
    const now = Math.floor(Date.now() / 1000);
    const signingInput = `${encode({ alg: "RS256", kid })}.${encode({
      iss: clientId, sub: clientId,
      aud: `${origin}${path}/oauth2/token`,
      iat: now, exp: now + 180, jti: crypto.randomUUID(),
    })}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5", key.privateKey, new TextEncoder().encode(signingInput),
    );
    const grant = await connect(clientId, account.cookie, account.orgId, {
      callbackUri, clientAssertion: `${signingInput}.${urlSafe(new Uint8Array(signature))}`,
    });
    expect(await expectJson(await tool(grant.access_token, "list_my_companies"))).toMatchObject({
      result: { structuredContent: { companies: expect.arrayContaining([expect.objectContaining({ connected: true })]) } },
    });
  } finally {
    mock.mockRestore();
  }
});
