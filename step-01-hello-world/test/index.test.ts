import { exports as worker } from "cloudflare:workers";
import { expect, it } from "vitest";
import { rpcRequest } from "./rpc";

async function rpc(method: string, params?: Record<string, unknown>, id?: number) {
  const response = await worker.default.fetch(rpcRequest(method, params, id));
  expect(response.status).toBe(200);
  expect(response.headers.has("Mcp-Session-Id")).toBe(false);
  return response.json();
}

it("lists both typed tools on a fresh request", async () => {
  expect(await rpc("tools/list")).toMatchObject({
    result: {
      tools: [
        { name: "greet", inputSchema: { required: ["name"] }, outputSchema: { type: "object" } },
        { name: "get_time", annotations: { readOnlyHint: true } },
      ],
    },
  });
});

it("keeps 20 concurrent greetings isolated", async () => {
  await Promise.all(Array.from({ length: 20 }, async (_, index) => {
    const name = `Sales rep ${index + 1}`;
    const greeting = `Hello, ${name}! Welcome to Stockroom.`;
    expect(await rpc("tools/call", { name: "greet", arguments: { name } }, index + 1))
      .toMatchObject({
        id: index + 1,
        result: {
          structuredContent: { greeting },
          content: [{ type: "text", text: greeting }],
        },
      });
  }));
});

it.each([undefined, "Asia/Karachi"])("returns the time for %s", async (timezone) => {
  expect(await rpc("tools/call", { name: "get_time", arguments: { timezone } }))
    .toMatchObject({
      result: {
        structuredContent: {
          timezone: timezone ?? "UTC",
          instant: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          localTime: expect.any(String),
        },
      },
    });
});

it("returns a recoverable error for an unknown time zone", async () => {
  expect(await rpc("tools/call", {
    name: "get_time",
    arguments: { timezone: "Asia/Stockroom" },
  })).toMatchObject({
    result: { isError: true, content: [{ text: expect.stringContaining("Asia/Karachi") }] },
  });
});
