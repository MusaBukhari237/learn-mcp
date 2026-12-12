import { createExecutionContext } from "cloudflare:test";
import { env, exports as worker } from "cloudflare:workers";
import { expect, it } from "vitest";
import entrypoint from "../src/index";
import { noteOutput } from "../src/note-schemas";
import { rpcRequest } from "./rpc";

const rpc = (method: string, params?: Record<string, unknown>) =>
  worker.default.fetch(rpcRequest(method, params));
const call = (name: string, args: Record<string, unknown>) =>
  rpc("tools/call", { name, arguments: args });

async function create(send = call) {
  const response = await send("create_note", {
    title: "Karachi Foods quote",
    text: "Send the wholesale quote Friday.",
    tags: ["follow-up"],
  });
  const body = await response.json<{ result: { structuredContent: unknown } }>();
  return noteOutput.parse(body.result.structuredContent).note;
}

it("advertises the resource template and reads the same note data as the tool", async () => {
  const note = await create();
  const uri = `note://${note.id}`;
  expect(await (await rpc("resources/templates/list")).json()).toMatchObject({
    result: { resourceTemplates: [{ uriTemplate: "note://{id}", mimeType: "text/plain" }] },
  });
  expect(await (await rpc("resources/list")).json()).toMatchObject({
    result: { resources: expect.arrayContaining([{ uri, name: note.title, mimeType: "text/plain" }]) },
  });
  expect(await (await rpc("resources/read", { uri })).json()).toMatchObject({
    result: { contents: [{ uri, mimeType: "text/plain", text: note.text }] },
  });

  await call("delete_note", { id: note.id });
  expect(await (await rpc("resources/read", { uri })).json()).toMatchObject({
    error: { message: expect.stringContaining("unavailable") },
  });
});

it("lists summarize_notes and expands its optional tag", async () => {
  expect(await (await rpc("prompts/list")).json()).toMatchObject({
    result: { prompts: [{ name: "summarize_notes" }] },
  });
  for (const tag of [undefined, "follow-up"]) {
    const response = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag } });
    expect(await response.json()).toMatchObject({
      result: {
        messages: [{
          role: "user",
          content: { text: expect.stringContaining(tag ?? "across all tags") },
        }],
      },
    });
  }
});

it("rejects an invalid prompt tag", async () => {
  const result = await rpc("prompts/get", {
    name: "summarize_notes", arguments: { tag: "follow up\ninvalid" },
  });
  expect(await result.json()).toMatchObject({ error: { message: expect.stringMatching(/tag|invalid/i) } });
});

it("notifies a live subscriber after a create and a delete", async () => {
  // Direct calls preserve the test's I/O context while the live stream is held open.
  const send = (method: string, params: Record<string, unknown>) =>
    entrypoint.fetch(rpcRequest(method, params), env, createExecutionContext());
  const response = await send("subscriptions/listen", {
    notifications: { resourcesListChanged: true },
  });
  expect(response.status).toBe(200);
  const contentType = response.headers.get("content-type");
  expect(contentType, contentType?.includes("application/json") ? await response.text() : undefined)
    .toContain("text/event-stream");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();

  async function readUntil(method: string) {
    let buffer = "";
    while (!buffer.includes(method)) {
      const frame = await reader.read();
      expect(frame.done).toBe(false);
      buffer += decoder.decode(frame.value, { stream: true });
    }
    return buffer;
  }

  try {
    await readUntil("notifications/subscriptions/acknowledged");
    const mutate = (name: string, args: Record<string, unknown>) =>
      send("tools/call", { name, arguments: args });
    const note = await create(mutate);
    await readUntil("notifications/resources/list_changed");
    await mutate("delete_note", { id: note.id });
    await readUntil("notifications/resources/list_changed");
  } finally {
    await reader.cancel();
  }
});
