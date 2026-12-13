import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { z } from "zod";
import worker from "../src/index";
import { rpcRequest } from "./rpc";

export const origin = "https://learn-mcp-step-21.test-account.workers.dev";
export const resource = `${origin}/mcp`;
export const path = "/api/auth";
export const redirectUri = "https://claude.ai/api/mcp/auth_callback";
/** What a connector asks for: the read scope, the write scope and the admin scope. A test asks for fewer to try a limited token. */
export const fullScope = "mcp:inventory mcp:inventory:write mcp:admin offline_access";

export function http(route: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", "192.0.2.40");
  return worker.fetch(new Request(new URL(route, origin), { ...init, headers }), env);
}

export function authPost(route: string, body: unknown, cookie?: string, ip?: string) {
  return http(path + route, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      ...(ip ? { "cf-connecting-ip": ip } : {}),
      ...(cookie ? { cookie, origin } : {}),
    },
    body: JSON.stringify(body),
  });
}

export async function expectJson(response: Response, status = 200) {
  const raw = await response.text();
  expect(response.status, raw).toBe(status);
  return JSON.parse(raw) as unknown;
}

async function destination(response: Response) {
  const location = response.headers.get("location");
  if (location) return new URL(location, origin);
  const { url } = z.object({ url: z.string() }).parse(await expectJson(response));
  return new URL(url, origin);
}

let nextSignupAddress = 1;

export async function signup(name: string) {
  const email = `${crypto.randomUUID()}@example.com`;
  // Better Auth limits sign-ups per address. Each test account signs up from its own documentation-range address, as separate people would.
  const response = await authPost("/sign-up/email", {
    name,
    email,
    password: crypto.randomUUID(),
  }, undefined, `198.51.100.${nextSignupAddress++ % 250 + 1}`);
  const cookie = response.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
  const { user } = z.object({ user: z.object({ id: z.string() }) }).parse(await expectJson(response));
  expect(cookie).toContain("session_token");
  return { cookie, userId: user.id, orgId: `personal-${user.id}`, name, email };
}

export async function registerDcr() {
  const result = await authPost("/oauth2/register", {
    client_name: "Test DCR client",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  return z.object({ client_id: z.string() }).parse(await expectJson(result, 201)).client_id;
}

export function urlSafe(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export async function authorize(clientId: string, cookie?: string, callback = redirectUri, scope = fullScope) {
  const verifier = urlSafe(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = urlSafe(new Uint8Array(await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(verifier),
  )));
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: callback,
    resource,
    scope,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  const response = await http(`${path}/oauth2/authorize?${params}`, {
    redirect: "manual",
    headers: cookie ? { cookie } : {},
  });
  return { response, verifier, state };
}

type ClientOptions = { callbackUri?: string; clientAssertion?: string; scope?: string };

export async function beginConnection(
  clientId: string,
  cookie: string,
  orgId: string,
  options: ClientOptions = {},
) {
  const callbackUri = options.callbackUri ?? redirectUri;
  const { response, verifier, state } = await authorize(clientId, cookie, callbackUri, options.scope);
  const company = await destination(response);
  expect(company.pathname).toBe("/select-company");
  expect(await (await http(company.href, { headers: { cookie } })).text()).toContain("Choose a company");

  await expectJson(await http("/select-company", {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin },
    body: JSON.stringify({ organizationId: orgId, oauth_query: company.search.slice(1) }),
  }));
  return { clientId, cookie, company, callbackUri, verifier, state, options };
}

export async function finishConnection(flow: Awaited<ReturnType<typeof beginConnection>>) {
  const { clientId, cookie, company, callbackUri, verifier, state, options } = flow;
  const continuation = await authPost("/oauth2/continue", {
    postLogin: true, oauth_query: company.search.slice(1),
  }, cookie);

  let callback = await destination(continuation);
  if (callback.pathname === "/consent") {
    expect(await (await http(callback.href, { headers: { cookie } })).text())
      .toContain("Allow connector access?");
    callback = await destination(await authPost("/oauth2/consent", {
      accept: true, oauth_query: callback.search.slice(1),
    }, cookie));
  }
  expect(callback.origin + callback.pathname).toBe(callbackUri);
  expect(callback.searchParams.get("iss")).toBe(origin);
  expect(callback.searchParams.get("state")).toBe(state);
  const code = z.string().min(1).parse(callback.searchParams.get("code"));
  const responseToken = await http(`${path}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: callbackUri,
      code,
      code_verifier: verifier,
      resource,
      ...(options.clientAssertion ? {
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: options.clientAssertion,
      } : {}),
    }),
  });
  return z.object({ access_token: z.string(), refresh_token: z.string() })
    .parse(await expectJson(responseToken));
}

export async function connect(clientId: string, cookie: string, orgId: string, options?: ClientOptions) {
  return finishConnection(await beginConnection(clientId, cookie, orgId, options));
}

export function mcpRequest(token: string | undefined, method: string, params?: Record<string, unknown>, capabilities?: Record<string, unknown>) {
  const request = rpcRequest(method, params, 1, origin, capabilities);
  request.headers.set("host", new URL(origin).host);
  if (token) request.headers.set("authorization", `Bearer ${token}`);
  return worker.fetch(request, env);
}

export const tool = (token: string, name: string, args: Record<string, unknown> = {}) =>
  mcpRequest(token, "tools/call", { name, arguments: args });

/**
 * A destructive tool, called the way a client without forms calls it: the first answer carries a summary and a token,
 * and the second call sends the token back with the same arguments. A tool that needed no confirmation answers once.
 */
export async function confirmedTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const first = await tool(token, name, args);
  if (first.status !== 200) return first;
  const text = JSON.stringify(await first.clone().json());
  const sealed = /confirmationToken: ([A-Za-z0-9._-]+)/.exec(text)?.[1];
  return sealed ? tool(token, name, { ...args, confirmationToken: sealed }) : first;
}
