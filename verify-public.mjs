// Run with Node 24. No keys, no writes and no third-party packages.
// Only public teaching endpoints are queried. Note contents are never printed.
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
