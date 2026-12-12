import { exports as worker } from "cloudflare:workers";
import { expect, it } from "vitest";
import { z } from "zod";
import { listOutput, noteOutput } from "../src/note-schemas";
import { rpcRequest } from "./rpc";

const reply = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    structuredContent: z.unknown().optional(),
    content: z.array(z.object({ text: z.string() })).optional(),
    tools: z.unknown().optional(),
  }).optional(),
  error: z.unknown().optional(),
});

async function rpc(method: string, params?: Record<string, unknown>) {
  const response = await worker.default.fetch(rpcRequest(method, params));
  return reply.parse(await response.json());
}

const call = (name: string, args: Record<string, unknown>) =>
  rpc("tools/call", { name, arguments: args });

async function create(title: string, tags?: string[]) {
  const { result } = await call("create_note", {
    title, text: "Send the updated quote Friday.", tags,
  });
  return noteOutput.parse(result?.structuredContent).note;
}

it("advertises four narrow tools and the correct confirmation hints", async () => {
  expect(await rpc("tools/list")).toMatchObject({
    result: {
      tools: [
        { name: "list_notes", annotations: { readOnlyHint: true } },
        { name: "get_note", annotations: { readOnlyHint: true } },
        { name: "create_note", annotations: { readOnlyHint: false, destructiveHint: false } },
        { name: "delete_note", annotations: { readOnlyHint: false, destructiveHint: true } },
      ],
    },
  });
});

it("creates, reads and deletes a note across separate MCP requests", async () => {
  const note = await create("Quote for Karachi Foods", ["follow-up", "follow-up"]);
  expect(note.tags).toEqual(["follow-up"]);
  expect(await call("get_note", { id: note.id })).toMatchObject({
    result: { structuredContent: { note } },
  });
  expect(await call("delete_note", { id: note.id })).toMatchObject({
    result: { structuredContent: { id: note.id, deleted: true } },
  });
  expect(await call("get_note", { id: note.id })).toMatchObject({
    result: { isError: true, content: [{ text: expect.stringContaining("list_notes") }] },
  });
});

it("lists summaries with a tag filter and pages through a small cursor window", async () => {
  const filterTag = `qa-${crypto.randomUUID().slice(0, 8)}`;
  const first = await create("Pricing follow-up", [filterTag]);
  const second = await create("Renewal follow-up", [filterTag]);
  await create("Different account");

  const matches = new Set<string>();
  let cursor: string | undefined;
  for (let pageIndex = 0; pageIndex < 20; pageIndex++) {
    const { result } = await call("list_notes", { tag: filterTag, cursor, limit: 1 });
    const page = listOutput.parse(result?.structuredContent);
    expect(page.notes.length).toBeLessThanOrEqual(1);
    for (const summary of page.notes) {
      expect(summary).not.toHaveProperty("text");
      expect(matches.has(summary.id)).toBe(false);
      matches.add(summary.id);
    }
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  expect(matches).toEqual(new Set([first.id, second.id]));
});

it("returns a recovery hint for a missing note on delete", async () => {
  expect(await call("delete_note", { id: crypto.randomUUID() })).toMatchObject({
    result: { isError: true, content: [{ text: expect.stringContaining("list_notes") }] },
  });
});

it("rejects a malformed note ID", async () => {
  const invalid = await call("get_note", { id: "Karachi Foods" });
  expect(invalid.result?.isError || invalid.error).toBeTruthy();
  expect(JSON.stringify(invalid)).toMatch(/id|uuid/i);
});

it("rejects a blank title and unexpected fields", async () => {
  const invalid = await call("create_note", { title: " ", text: "note", admin: true });
  expect(invalid.result?.isError || invalid.error).toBeTruthy();
  expect(JSON.stringify(invalid)).toMatch(/title|admin/i);
});
