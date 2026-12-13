import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { argumentsDigest, clientCanElicit, confirmationCodec, confirmations, confirmationTtlSeconds, keyIsUsable } from "../../src/confirm";
import { createWorld, harbor, people, summit, testConfirmationSecret, type Person, type World } from "./world";

// Step 16: a destructive tool does nothing until the person confirms, the stateless way. Every refusal below is
// followed by a look at the database, because "refused" only counts if nothing changed.

let world: World;
beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });
afterEach(() => vi.useRealTimers());
// A confirmed call is two write calls and the limit is 20 a minute, so every test starts a fresh window.
beforeEach(() => { world.clock.now += 3_600_000; });

const admin = people.harborAdmin;
const otherAdmin: Person = { ...people.harborAdmin, userId: "user-harbor-admin-2" };
const form = { elicitation: { form: {} } };

let n = 0;
/** A fresh document name each time, so a test cannot be fooled by what an earlier test saved. */
const doc = () => ({
  documentId: `gift-cards-${++n}`, title: "Gift cards", text: "1. Gift cards cannot be refunded for cash.",
});
const documentRows = async (org: string, id: string) =>
  (await world.shared.query("SELECT document_id FROM policy_documents WHERE org_id = $1 AND document_id = $2", [org, id])).rows.length;

const callTool = (person: Person, args: Record<string, unknown>, extra: Record<string, unknown> = {}, name = "add_policy_document", capabilities = form) =>
  world.rpc(person, "tools/call", { name, arguments: args, ...extra }, capabilities);

/** First call: the server asks. Returns the state to echo back. */
async function ask(person: Person, args: Record<string, unknown>, name = "add_policy_document") {
  const first = await callTool(person, args, {}, name);
  expect(first.result?.resultType, JSON.stringify(first)).toBe("input_required");
  return { state: first.result!.requestState as string, request: first.result!.inputRequests.confirm as { method: string; params: { message: string; requestedSchema: Record<string, any> } } }; // eslint-disable-line -- wire shape
}

const answer = (typed: string) => ({ inputResponses: { confirm: { action: "accept", content: { confirmation: typed } } } });

describe("with a client that can show a form", () => {
  it("asks first: the server writes nothing, says exactly what will happen, and seals what it will check", async () => {
    const args = doc();
    const { state, request } = await ask(admin, args);
    expect(request.method).toBe("elicitation/create");
    expect(request.params.message).toContain(args.documentId);
    expect(request.params.message).toContain(`type ${args.documentId}`);
    expect(request.params.requestedSchema).toMatchObject({ type: "object", required: ["confirmation"], properties: { confirmation: { type: "string" } } });
    expect(await documentRows(harbor, args.documentId)).toBe(0);
    // Signed, not encrypted: the state names what it is bound to and holds a digest of the arguments, never the arguments.
    const payload = JSON.parse(atob(state.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { p: Record<string, string>; exp: number; b: string };
    expect(Object.keys(payload.p).sort()).toEqual(["args", "mode", "nonce", "org", "tool", "user", "v"]);
    expect(payload.p).toMatchObject({ tool: "add_policy_document", org: harbor, user: admin.userId, mode: "elicit" });
    expect(payload.p.args).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(payload)).not.toContain(args.text);
    expect(payload.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(confirmationTtlSeconds);
    expect(payload.b).toBeTruthy(); // the binding to company, user and method is in there, as a tag
  });

  it("does the action once the person types the word, and only once", async () => {
    const args = doc();
    const { state } = await ask(admin, args);
    const done = await callTool(admin, args, { requestState: state, ...answer(args.documentId) });
    expect(done.result?.isError).toBeFalsy();
    expect(done.result?.structuredContent).toMatchObject({ documentId: args.documentId, version: 1 });
    expect(await documentRows(harbor, args.documentId)).toBe(1);
    // The same answer sent again (a double click, a retry after a lost reply) is refused: the nonce is spent.
    const again = await callTool(admin, args, { requestState: state, ...answer(args.documentId) });
    expect(again.result?.isError).toBe(true);
    expect(JSON.stringify(again.result)).toContain("already used");
    expect((await world.shared.query("SELECT version FROM policy_documents WHERE org_id = $1 AND document_id = $2", [harbor, args.documentId])).rows).toEqual([{ version: 1 }]);
  });

  it("accepts the word in any case and with spaces around it", async () => {
    const args = doc();
    const { state } = await ask(admin, args);
    expect((await callTool(admin, args, { requestState: state, ...answer(`  ${args.documentId.toUpperCase()} `) })).result?.isError).toBeFalsy();
  });

  it.each([
    ["the wrong word", answer("something else")],
    ["an empty answer", answer("")],
    ["no answer at all", {}],
    ["a decline", { inputResponses: { confirm: { action: "decline" } } }],
    ["a cancel", { inputResponses: { confirm: { action: "cancel" } } }],
    ["an answer under another key", { inputResponses: { other: { action: "accept", content: { confirmation: "x" } } } }],
    ["a non-text answer", { inputResponses: { confirm: { action: "accept", content: { confirmation: 42 } } } }],
  ])("changes nothing for %s", async (_label, extra) => {
    const args = doc();
    const { state } = await ask(admin, args);
    const refused = await callTool(admin, args, { requestState: state, ...extra });
    expect(refused.result?.isError).toBe(true);
    expect(await documentRows(harbor, args.documentId)).toBe(0);
  });

  it("refuses state that was altered, cut short or sealed with another key, as an invalid request", async () => {
    const args = doc();
    const { state } = await ask(admin, args);
    const [head, body, mac] = state.split(".") as [string, string, string];
    const flipped = `${head}.${body}.${(mac[0] === "A" ? "B" : "A") + mac.slice(1)}`;
    const forgedBody = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), exp: 9_999_999_999 })).toString("base64url");
    const foreign = await createRequestStateCodec({ key: "another-key-that-is-long-enough-000", ttlSeconds: 300 }).mint({ v: 1, mode: "elicit", tool: "add_policy_document", args: await argumentsDigest(args), org: harbor, user: admin.userId, nonce: crypto.randomUUID() });
    for (const bad of [flipped, `${head}.${forgedBody}.${mac}`, state.slice(0, -6), "garbage", foreign]) {
      const refused = await callTool(admin, args, { requestState: bad, ...answer(args.documentId) });
      expect(refused.result, bad.slice(0, 12)).toBeUndefined();
      expect(refused.error?.code, bad.slice(0, 12)).toBe(-32602);
    }
    expect(await documentRows(harbor, args.documentId)).toBe(0);
  });

  it("refuses state that has expired", async () => {
    const args = doc();
    const { state } = await ask(admin, args);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + (confirmationTtlSeconds + 5) * 1000 });
    const refused = await callTool(admin, args, { requestState: state, ...answer(args.documentId) });
    expect(refused.error?.code).toBe(-32602);
    expect(await documentRows(harbor, args.documentId)).toBe(0);
  });

  it("refuses state that another user of the same company, or a user of another company, sends back", async () => {
    const args = doc();
    const { state } = await ask(admin, args);
    for (const stranger of [otherAdmin, people.summitAdmin, people.ridgeAdmin]) {
      const refused = await callTool(stranger, args, { requestState: state, ...answer(args.documentId) });
      expect(refused.error?.code, stranger.userId).toBe(-32602);
    }
    for (const org of [harbor, summit, "demo-ridge"]) expect(await documentRows(org, args.documentId)).toBe(0);
    // The person it was made for can still use it.
    expect((await callTool(admin, args, { requestState: state, ...answer(args.documentId) })).result?.isError).toBeFalsy();
  });

  it("refuses a confirmation that was given for different arguments, or for a different tool", async () => {
    const asked = doc();
    const other = doc();
    const { state } = await ask(admin, asked);
    const changed = await callTool(admin, other, { requestState: state, ...answer(other.documentId) });
    expect(changed.result?.isError).toBe(true);
    expect(JSON.stringify(changed.result)).toContain("given for something else");
    // Same state, different tool.
    const csv = `customer_id,ordered_on,product_id,quantity\nharbor-customer,2026-12-05,harbor-tape,1`;
    const swapped = await callTool(admin, { csv }, { requestState: state, ...answer("IMPORT") }, "bulk_import_orders");
    expect(swapped.result?.isError).toBe(true);
    expect(await documentRows(harbor, asked.documentId)).toBe(0);
    expect(await documentRows(harbor, other.documentId)).toBe(0);
    expect((await world.shared.query("SELECT 1 FROM imports WHERE org_id = $1 AND csv_hash = $2", [harbor, "x"])).rows).toHaveLength(0);
  });

  it("does not ask a person who may not do the thing: they get the tool's own 403", async () => {
    const refused = await callTool(people.harborMember, doc());
    expect(refused.result?.resultType).not.toBe("input_required");
    expect(refused.result?.isError).toBe(true);
    expect(JSON.stringify(refused.result)).toContain("403 Forbidden");
  });

  it("confirms the other destructive tools the same way", async () => {
    const csv = `customer_id,ordered_on,product_id,quantity\nharbor-customer,2026-12-05,harbor-tape,1`;
    const before = (await world.shared.query("SELECT count(*)::int AS n FROM imports WHERE org_id = $1", [harbor])).rows[0];
    const { state, request } = await ask(admin, { csv }, "bulk_import_orders");
    expect(request.params.message).toContain("IMPORT");
    expect((await world.shared.query("SELECT count(*)::int AS n FROM imports WHERE org_id = $1", [harbor])).rows[0]).toEqual(before);
    const done = await callTool(admin, { csv }, { requestState: state, ...answer("IMPORT") }, "bulk_import_orders");
    expect(done.result?.structuredContent).toMatchObject({ delivery: "queued", repeated: false });

    const draft = await ask(people.harborMember, {}, "clear_draft");
    expect(draft.request.params.message).toContain("draft");
    expect((await callTool(people.harborMember, {}, { requestState: draft.state, ...answer("CLEAR") }, "clear_draft")).result?.structuredContent).toEqual({ cleared: false });
  });
});

describe("with a client that cannot show a form: two plain calls", () => {
  const first = (person: Person, args: Record<string, unknown>, name = "add_policy_document") => world.call(person, name, args);
  const tokenOf = (call: { content: Array<{ text?: string }> }) => /confirmationToken: (\S+)/.exec(call.content.map((part) => part.text ?? "").join("\n"))![1]!;

  it("answers the first call with a summary and a sealed token, and changes nothing", async () => {
    const args = doc();
    const asked = await first(admin, args);
    expect(asked.isError).toBe(true);
    expect(asked.text).toContain("Confirmation needed");
    expect(asked.text).toContain(args.documentId);
    expect(tokenOf(asked)).toMatch(/^v1\./);
    expect(await documentRows(harbor, args.documentId)).toBe(0);
  });

  it("does the action on the second call with the token, once", async () => {
    const args = doc();
    const token = tokenOf(await first(admin, args));
    const done = await world.call(admin, "add_policy_document", { ...args, confirmationToken: token });
    expect(done.isError).toBe(false);
    expect(done.data).toMatchObject({ documentId: args.documentId });
    const again = await world.call(admin, "add_policy_document", { ...args, confirmationToken: token });
    expect(again.isError).toBe(true);
    expect(again.text).toContain("already used");
  });

  it("refuses a token that is invented, altered, expired, for other arguments, or for another tool", async () => {
    const args = doc();
    const token = tokenOf(await first(admin, args));
    const other = doc();
    const csv = `customer_id,ordered_on,product_id,quantity\nharbor-customer,2026-12-05,harbor-tape,1`;
    const tries: Array<[string, () => ReturnType<typeof first>, string]> = [
      ["invented", () => world.call(admin, "add_policy_document", { ...args, confirmationToken: "v1.AAAA.BBBB-not-a-real-token" }), "not valid"],
      ["altered", () => world.call(admin, "add_policy_document", { ...args, confirmationToken: `${token.slice(0, -3)}AAA` }), "not valid"],
      ["other arguments", () => world.call(admin, "add_policy_document", { ...other, confirmationToken: token }), "given for something else"],
      ["other tool", () => world.call(admin, "bulk_import_orders", { csv, confirmationToken: token }), "given for something else"],
    ];
    for (const [label, run, expected] of tries) {
      const refused = await run();
      expect(refused.isError, label).toBe(true);
      expect(refused.text, label).toContain(expected);
    }
    expect(await documentRows(harbor, args.documentId)).toBe(0);
    expect(await documentRows(harbor, other.documentId)).toBe(0);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + (confirmationTtlSeconds + 5) * 1000 });
    const expired = await world.call(admin, "add_policy_document", { ...args, confirmationToken: token });
    vi.useRealTimers();
    expect(expired.text).toContain("expired");
    expect(await documentRows(harbor, args.documentId)).toBe(0);
  });

  it("refuses a token replayed by another user of the same company, or by a user of another company", async () => {
    const args = doc();
    const token = tokenOf(await first(admin, args));
    for (const stranger of [otherAdmin, people.summitAdmin, people.ridgeAdmin]) {
      const refused = await world.call(stranger, "add_policy_document", { ...args, confirmationToken: token });
      expect(refused.isError, stranger.userId).toBe(true);
      expect(refused.text, stranger.userId).toContain("not valid for this request");
    }
    for (const org of [harbor, summit, "demo-ridge"]) expect(await documentRows(org, args.documentId)).toBe(0);
  });

  it("a sealed token and a form's state are not interchangeable", async () => {
    const args = doc();
    const { state } = await ask(admin, args);
    const asToken = await world.call(admin, "add_policy_document", { ...args, confirmationToken: state });
    expect(asToken.isError).toBe(true);
    expect(asToken.text).toContain("not valid");
    const token = tokenOf(await first(admin, args));
    const asState = await callTool(admin, args, { requestState: token, ...answer(args.documentId) });
    expect(asState.result?.isError ?? true).toBe(true);
    expect(await documentRows(harbor, args.documentId)).toBe(0);
  });

  it("the confirmedCall helper (the dance a plain client does) completes the action", async () => {
    const args = doc();
    expect((await world.confirmedCall(admin, "add_policy_document", args)).isError).toBe(false);
    expect(await documentRows(harbor, args.documentId)).toBe(1);
  });
});

describe("the pieces", () => {
  it("lists a confirmation for every tool that says it is destructive", async () => {
    const listed = await world.rpc(admin, "tools/list");
    const destructive = (listed.result!.tools as Array<{ name: string; annotations?: { destructiveHint?: boolean } }>)
      .filter((tool) => tool.annotations?.destructiveHint === true).map((tool) => tool.name);
    expect(destructive.length).toBeGreaterThan(0);
    for (const name of destructive) expect(Object.keys(confirmations), name).toContain(name);
    // And the confirmations are for tools that exist, so a typo here cannot leave a tool unprotected without notice.
    const names = new Set((listed.result!.tools as Array<{ name: string }>).map((tool) => tool.name));
    for (const name of Object.keys(confirmations)) if (name !== "remove_member") expect(names.has(name), name).toBe(true);
  });

  it("describes every confirmed tool's confirmation in words, from its arguments only", () => {
    for (const [name, policy] of Object.entries(confirmations)) {
      const args = { email: "someone@example.com", documentId: "returns", text: "1. A.", csv: "a,b", runId: crypto.randomUUID() };
      expect(policy.summary(args).length, name).toBeGreaterThan(20);
      expect(policy.word(args).length, name).toBeGreaterThan(0);
    }
  });

  it("digests the same arguments to the same value whatever the order, and different arguments differently", async () => {
    expect(await argumentsDigest({ a: 1, b: { c: [1, 2], d: "x" } })).toBe(await argumentsDigest({ b: { d: "x", c: [1, 2] }, a: 1 }));
    expect(await argumentsDigest({ a: 1 })).not.toBe(await argumentsDigest({ a: 2 }));
    expect(await argumentsDigest({ a: 1, b: undefined })).toBe(await argumentsDigest({ a: 1 }));
    expect(await argumentsDigest({ email: "a@example.com" })).not.toBe(await argumentsDigest({ email: "A@example.com" }));
  });

  it("will not start without a usable key, and says so instead of confirming with nothing behind it", async () => {
    for (const bad of [undefined, "", "short", "replace-me-with-openssl-rand-base64-32"]) {
      expect(keyIsUsable(bad), String(bad)).toBe(false);
      expect(confirmationCodec(bad, admin)).toBeNull();
    }
    expect(keyIsUsable(testConfirmationSecret)).toBe(true);
    expect(confirmationCodec(testConfirmationSecret, admin)).not.toBeNull();
  });

  it("recognises a client that can show a form, a form-only client, and one that cannot", async () => {
    const fake = (capabilities: Record<string, unknown> | undefined, legacy?: Record<string, unknown>) => clientCanElicit(
      { server: { getClientCapabilities: () => legacy } } as never,
      { mcpReq: { envelope: capabilities === undefined ? undefined : { "io.modelcontextprotocol/clientCapabilities": capabilities } } } as never,
    );
    expect(fake({ elicitation: { form: {} } })).toBe(true);
    expect(fake({ elicitation: {} })).toBe(true);
    expect(fake({ elicitation: { url: {} } })).toBe(false);
    expect(fake({})).toBe(false);
    expect(fake(undefined, { elicitation: { form: {} } })).toBe(true);
    expect(fake(undefined, undefined)).toBe(false);
  });
});
