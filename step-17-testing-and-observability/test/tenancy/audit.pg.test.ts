import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { auditSink, classify } from "../../src/audit";
import { readLimit } from "../../src/user-state-core";
import { tenantDb } from "../../src/tenant-router";
import { probe } from "../postgres/matrix";
import { createWorld, harbor, people, summit, type Person, type World } from "./world";

// Step 16: the audit log. One row for every tool call: who, which tool, how it went, how long. Never the arguments.

let world: World;
beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });
beforeEach(() => { world.clock.now += 3_600_000; });

const admin = people.harborAdmin;
const rows = async (org = harbor, where = "true") => (await world.shared.query<{
  user_id: string; actor: string; tool: string; outcome: string; error_type: string | null; duration_ms: number; request_id: string;
}>(`SELECT user_id, actor, tool, outcome, error_type, duration_ms, request_id FROM audit_log WHERE org_id = $1 AND ${where} ORDER BY id`, [org])).rows;

describe("what is recorded", () => {
  it("writes one row for a call that worked, with the person, the tool and the company", async () => {
    await world.call(admin, "describe_schema");
    const [row] = (await rows(harbor, "tool = 'describe_schema'")).slice(-1);
    expect(row).toMatchObject({ user_id: admin.userId, actor: "user", tool: "describe_schema", outcome: "ok", error_type: null });
    expect(row!.duration_ms).toBeGreaterThanOrEqual(0);
    expect(row!.request_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("records a refusal for a person who may not do the thing, as refused, with a class and no message", async () => {
    await world.call(people.harborMember, "add_policy_document", { documentId: "audit-refusal", title: "x", text: "1. A rule." });
    const [row] = (await rows(harbor, "tool = 'add_policy_document' AND outcome = 'refused'")).slice(-1);
    expect(row).toMatchObject({ user_id: people.harborMember.userId, outcome: "refused", error_type: "forbidden" });
  });

  it("records a failed call as an error with a fixed class, and a confirmation request as needing confirmation", async () => {
    await world.call(admin, "create_order", { customerId: "no-such-customer", orderedOn: "2026-12-05", items: [{ productId: "no-such-product", quantity: 1 }] });
    expect((await rows(harbor, "tool = 'create_order'")).at(-1)).toMatchObject({ outcome: "error", error_type: "tool_error" });
    await world.call(admin, "add_policy_document", { documentId: "audit-ask", title: "x", text: "1. A rule." });
    expect((await rows(harbor, "tool = 'add_policy_document'")).at(-1)).toMatchObject({ outcome: "needs_confirmation", error_type: null });
  });

  it("records a form that was asked, and a confirmation that was answered with a no", async () => {
    const args = { documentId: "audit-form", title: "x", text: "1. A rule." };
    const first = await world.rpc(admin, "tools/call", { name: "add_policy_document", arguments: args }, { elicitation: { form: {} } });
    expect((await rows(harbor, "tool = 'add_policy_document'")).at(-1)?.outcome).toBe("needs_confirmation");
    await world.rpc(admin, "tools/call", {
      name: "add_policy_document", arguments: args, requestState: first.result!.requestState, inputResponses: { confirm: { action: "decline" } },
    }, { elicitation: { form: {} } });
    expect((await rows(harbor, "tool = 'add_policy_document'")).at(-1)?.outcome).toBe("cancelled");
  });

  it("records a confirmed action as ok, after the one that asked", async () => {
    const args = { documentId: "audit-done", title: "x", text: "1. A rule." };
    expect((await world.confirmedCall(admin, "add_policy_document", args)).isError).toBe(false);
    const recent = (await rows(harbor, "tool = 'add_policy_document'")).slice(-2).map((row) => row.outcome);
    expect(recent).toEqual(["needs_confirmation", "ok"]);
  });

  it("never stores what was asked: no arguments, no text, no secret, no name", async () => {
    const secret = "hunter2-audit-canary";
    await world.call(admin, "add_to_draft", { customerId: "harbor-customer", orderedOn: "2026-12-05" });
    await world.call(admin, "add_policy_document", { documentId: "canary", title: secret, text: `1. ${secret}` });
    const columns = (await world.shared.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'audit_log' ORDER BY ordinal_position")).rows.map((row) => row.column_name);
    expect(columns).toEqual(["org_id", "id", "at", "user_id", "actor", "request_id", "tool", "outcome", "error_type", "duration_ms"]);
    expect(JSON.stringify((await world.shared.query("SELECT * FROM audit_log")).rows)).not.toContain(secret);
    expect(JSON.stringify((await world.shared.query("SELECT * FROM audit_log")).rows)).not.toContain("harbor-customer");
  });

  it("classifies results by what they say, not by luck", () => {
    expect(classify({ content: [{ text: "ok" }] })).toEqual({ outcome: "ok", errorType: null });
    expect(classify({ resultType: "input_required" })).toEqual({ outcome: "needs_confirmation", errorType: null });
    expect(classify({ isError: true, _meta: { "stockroom/confirmation": "required" } })).toEqual({ outcome: "needs_confirmation", errorType: null });
    expect(classify({ isError: true, _meta: { "stockroom/confirmation": "declined" } })).toEqual({ outcome: "cancelled", errorType: null });
    expect(classify({ isError: true, content: [{ text: "403 Forbidden. Only a company owner or admin can x." }] })).toEqual({ outcome: "refused", errorType: "forbidden" });
    expect(classify({ isError: true, content: [{ text: "Rate limit reached: at most 20 write calls" }] })).toEqual({ outcome: "refused", errorType: "rate_limited" });
    expect(classify({ isError: true, content: [{ text: "That confirmation expired." }] })).toEqual({ outcome: "refused", errorType: "confirmation" });
    expect(classify({ isError: true, content: [{ text: "Could not list orders." }] })).toEqual({ outcome: "error", errorType: "tool_error" });
    expect(classify(undefined)).toEqual({ outcome: "ok", errorType: null });
  });
});

describe("rate limits, for reads too", () => {
  it("refuses the call after the read limit, says so in words, and counts reads apart from writes", async () => {
    const reader: Person = { ...people.harborAdmin, userId: "user-reader-limit" };
    const outcomes = await world.withClient(reader, async (client) => {
      const results: boolean[] = [];
      for (let call = 0; call <= readLimit.calls; call++) results.push((await client.callTool({ name: "describe_schema", arguments: {} })).isError === true);
      return results;
    });
    expect(outcomes.slice(0, readLimit.calls).every((refused) => !refused)).toBe(true);
    expect(outcomes.at(-1)).toBe(true);
    const refusal = await world.call(reader, "describe_schema");
    expect(refusal.text).toContain(`at most ${readLimit.calls} read calls`);
    // Writes have their own counter, so a person who read a lot can still write.
    expect((await world.call(reader, "add_to_draft", { orderedOn: "2026-12-05" })).isError).toBe(false);
    // A different person, or the same user ID in another company, is not slowed down.
    expect((await world.call({ ...people.summitAdmin, userId: reader.userId }, "describe_schema")).isError).toBe(false);
    // And the window moves on.
    world.clock.now += 61_000;
    expect((await world.call(reader, "describe_schema")).isError).toBe(false);
    expect((await rows(harbor, "outcome = 'refused' AND error_type = 'rate_limited'")).length).toBeGreaterThan(0);
  }, 120_000);
});

describe("reading the log", () => {
  it("lets an owner or admin read it, newest first, a page at a time, and filtered by tool", async () => {
    await world.call(admin, "get_company_settings");
    const page = await world.call(admin, "list_audit_log", { limit: 3 });
    expect(page.isError).toBe(false);
    expect(page.data!.entries).toHaveLength(3);
    const ids = (page.data!.entries as Array<{ id: string }>).map((entry) => Number(entry.id));
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect(page.data!.nextCursor).toBeTruthy();
    const next = await world.call(admin, "list_audit_log", { limit: 3, cursor: page.data!.nextCursor });
    expect((next.data!.entries as Array<{ id: string }>).every((entry) => Number(entry.id) < ids.at(-1)!)).toBe(true);
    const only = await world.call(admin, "list_audit_log", { tool: "get_company_settings", limit: 5 });
    expect((only.data!.entries as Array<{ tool: string }>).every((entry) => entry.tool === "get_company_settings")).toBe(true);
    expect(Object.keys((page.data!.entries as Array<object>)[0]!).sort()).toEqual(["actor", "at", "durationMs", "errorType", "id", "outcome", "tool", "userId"]);
  });

  it("refuses an ordinary member, and a made-up cursor or tool name", async () => {
    const refused = await world.call(people.harborMember, "list_audit_log", {});
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("403 Forbidden");
    for (const args of [{ cursor: "1; DROP TABLE audit_log" }, { tool: "Not A Tool!" }, { limit: 500 }, { orgId: summit }]) {
      const result = await world.call(admin, "list_audit_log", args).catch(() => ({ isError: true }));
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
  });

  it("shows a company only its own calls", async () => {
    await world.call(people.summitAdmin, "describe_schema");
    const harborSees = await world.call(admin, "list_audit_log", { limit: 50 });
    const summitSees = await world.call(people.summitAdmin, "list_audit_log", { limit: 50 });
    const users = (result: typeof harborSees) => new Set((result.data!.entries as Array<{ userId: string }>).map((entry) => entry.userId));
    expect(users(harborSees).has(people.summitAdmin.userId)).toBe(false);
    expect(users(summitSees).has(admin.userId)).toBe(false);
    expect(users(summitSees).has(people.summitAdmin.userId)).toBe(true);
  });

  it("shows work with no person behind it as a service, not as somebody's call", async () => {
    const ctx = { orgId: harbor, userId: "service:outbox-sweep", requestId: crypto.randomUUID() };
    await auditSink(tenantDb(world.env, admin, world.connect), ctx)({ tool: "sweep_outbox", outcome: "ok", errorType: null, durationMs: 3, actor: "service" });
    const seen = await world.call(admin, "list_audit_log", { tool: "sweep_outbox" });
    expect(seen.data!.entries).toEqual([expect.objectContaining({ actor: "service", userId: "service:outbox-sweep", tool: "sweep_outbox" })]);
  });
});

describe("the log cannot be rewritten, and a broken log does not break the work", () => {
  it("lets the connector add and read rows, never change or delete one, and never write for another company", async () => {
    const attempts = [
      "UPDATE audit_log SET outcome = 'ok'", "DELETE FROM audit_log", "TRUNCATE audit_log",
      "UPDATE audit_log SET user_id = 'someone-else'",
    ];
    for (const statement of attempts) {
      const result = await probe(world.shared, harbor, (sql) => sql.query(statement));
      expect("error" in result, statement).toBe(true);
    }
    const foreign = await probe(world.shared, harbor, (sql) => sql.query(
      "INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome, duration_ms) VALUES ($1, 'x', gen_random_uuid(), 'x', 'ok', 1)", [summit]));
    expect("error" in foreign).toBe(true);
    const own = await probe(world.shared, harbor, (sql, org) => sql.query(
      "INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome, duration_ms) VALUES ($1, 'x', gen_random_uuid(), 'x', 'ok', 1)", [org]));
    expect("value" in own).toBe(true);
    expect("error" in await probe(world.shared, harbor, (sql) => sql.query("INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome, duration_ms) VALUES ($1, 'x', gen_random_uuid(), 'x', 'made-up', 1)", [harbor]))).toBe(true);
  });

  it("carries on when the log cannot be written, and says so without leaking why", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = auditSink((async () => { throw new Error("postgresql://user:password@host/db is down"); }) as never, { orgId: harbor, userId: "u", requestId: crypto.randomUUID() });
    await expect(broken({ tool: "describe_schema", outcome: "ok", errorType: null, durationMs: 1 })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toContain("audit_write_failed");
    expect(String(warn.mock.calls[0]![0])).not.toContain("password");
    warn.mockRestore();
  });
});
