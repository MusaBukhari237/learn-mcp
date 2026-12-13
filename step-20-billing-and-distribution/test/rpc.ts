const protocolVersion = "2026-07-28";

export function rpcRequest(
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
  origin = "https://stockroom.test",
  capabilities: Record<string, unknown> = {},
) {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": protocolVersion,
    "mcp-method": method,
  });
  if (method === "tools/call" || method === "prompts/get") {
    headers.set("mcp-name", String(params.name));
  }
  if (method === "resources/read") headers.set("mcp-name", String(params.uri));
  if (method.startsWith("tasks/")) headers.set("mcp-name", String(params.taskId));

  return new Request(`${origin}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": protocolVersion,
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-tests", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": capabilities,
        },
      },
    }),
  });
}
