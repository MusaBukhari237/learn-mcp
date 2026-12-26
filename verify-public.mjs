// Run with Node 24. No keys, no writes and no third-party packages.
// Steps 01 to 03 are open and are called. Steps 04 to 21 need sign-in, so this checks what a stranger gets:
// a refusal that names the place to sign in, and discovery documents that agree with the address.
// Only public addresses are queried. Note contents are never printed.
import assert from "node:assert/strict";

const version = "2026-07-28";
async function rpc(step, method, params = {}) {
  const origin = "https://learn-mcp-step-" + step + ".stockroom-mb237.workers.dev";
  const result = await fetch(origin + "/mcp", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "content-type": "application/json",
      "accept": "application/json, text/event-stream",
      "mcp-protocol-version": version,
      "mcp-method": method,
      ...(params.name ? { "mcp-name": params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-smoke", version: "1.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  assert.equal(result.status, 200, step + " " + method + " HTTP " + result.status);
  const raw = await result.text();
  const body = result.headers.get("content-type")?.includes("text/event-stream")
    ? raw.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => JSON.parse(line.slice(5))).find(x => x.id === 1)
    : JSON.parse(raw);
  assert.ok(body?.id === 1 && body.result && !body.result.isError, step + " " + method + " error");
  return body.result;
}

for (const step of ["01", "02", "03"]) {
  const { tools } = await rpc(step, "tools/list");
  const names = tools.map(t => t.name).sort();
  if (step === "01") {
    assert.deepEqual(names, ["get_time", "greet"]);
    const result = await rpc(step, "tools/call", { name: "greet", arguments: { name: "Lahore" } });
    assert.match(result.structuredContent.greeting, /Lahore/);
  } else {
    assert.deepEqual(names, ["create_note", "delete_note", "get_note", "list_notes"]);
    const result = await rpc(step, "tools/call", { name: "list_notes", arguments: { tag: "demo" } });
    assert.ok(Array.isArray(result.structuredContent.notes));
  }
  if (step === "03") {
    assert.ok(Array.isArray((await rpc(step, "resources/list")).resources));
    assert.ok((await rpc(step, "prompts/list")).prompts.some(p => p.name === "summarize_notes"));
    const prompt = await rpc(step, "prompts/get", { name: "summarize_notes", arguments: { tag: "demo" } });
    assert.ok(prompt.messages.some(m => m.content.text?.includes("demo")));
  }
  console.log("Step " + step + " OK · " + names.join(", "));
}

// Two free Cloudflare accounts share the steps, because each allows ten sign-in databases.
const second = new Set(["09", "10", "11", "12", "13", "14", "17", "18", "19", "20"]);
const stranger = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
async function refuses(step) {
  const origin = `https://learn-mcp-step-${step}.stockroom-mb237${second.has(step) ? "-b" : ""}.workers.dev`;
  const get = (url, init) => fetch(url, { redirect: "error", signal: AbortSignal.timeout(20000), ...init });
  const ask = (headers = {}) => get(origin + "/mcp", { method: "POST", body: JSON.stringify(stranger),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": version, "mcp-method": "tools/list", ...headers } });
  const [none, forged] = await Promise.all([ask(), ask({ authorization: "Bearer not-a-real-token" })]);
  assert.equal(none.status, 401, step + " answered a caller with no token");
  assert.equal(forged.status, 401, step + " answered a caller with a made-up token");
  const pointer = /resource_metadata="([^"]+)"/.exec(none.headers.get("www-authenticate") ?? "")?.[1];
  assert.ok(pointer, step + " does not say where to sign in");
  const resource = await (await get(pointer)).json();
  assert.equal(resource.resource, origin + "/mcp");
  assert.deepEqual(resource.authorization_servers, [origin]);
  const server = await (await get(origin + "/.well-known/oauth-authorization-server")).json();
  assert.equal(server.issuer, origin);
  assert.ok(server.code_challenge_methods_supported.includes("S256"), step + " does not require PKCE");
  return "Step " + step + " OK · refuses strangers, sign-in documents agree · " + origin + "/mcp";
}
const locked = Array.from({ length: 18 }, (_, i) => String(i + 4).padStart(2, "0"));
for (const result of await Promise.allSettled(locked.map(refuses))) {
  if (result.status === "fulfilled") console.log(result.value);
  else { console.error("FAILED · " + result.reason.message); process.exitCode = 1; }
}
