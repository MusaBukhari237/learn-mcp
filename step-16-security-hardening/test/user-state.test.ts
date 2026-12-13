import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { userStateFor } from "../src/user-state-client";
import { draftIdleMs, UserStateCore } from "../src/user-state-core";
import { MapKv } from "./user-state-fixture";

describe("SQLite-backed user state", () => {
  it("allows exactly 20 simultaneous writes and leaves other users and companies unaffected", async () => {
    const orgId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const actor = userStateFor(exports.UserState, { orgId, userId });
    const results = await Promise.all(Array.from({ length: 30 }, () => actor.take()));
    expect(results.filter((result) => result.allowed)).toHaveLength(20);
    expect(results.filter((result) => !result.allowed)).toEqual(Array.from({ length: 10 }, () => ({
      allowed: false, retryAfterSeconds: expect.any(Number), limit: 20, windowSeconds: 60,
    })));
    expect((await userStateFor(exports.UserState, { orgId, userId: "other" }).take()).allowed).toBe(true);
    expect((await userStateFor(exports.UserState, { orgId: "another-org", userId }).take()).allowed).toBe(true);
  });

  it("freezes a confirmed draft across calls until a save succeeds", async () => {
    const actor = userStateFor(exports.UserState, { orgId: "harbor", userId: crypto.randomUUID() });
    await actor.updateDraft({ customerId: "a", add: [{ productId: "tape", quantity: 2 }] });
    const first = await actor.beginSubmit();
    if (first.status !== "ready") throw new Error("Expected ready draft");
    expect(await actor.beginSubmit()).toEqual(first);
    expect(await actor.clearDraft()).toBe("submitting");
    expect(await actor.updateDraft({ customerId: "b" })).toEqual({ ok: false, reason: "submitting" });
    expect(await actor.finishSubmit(first.draft.draftId, true)).toBe(true);
    expect(await actor.getDraft()).toBeNull();
  });
});

describe("alarm and rolling window", () => {
  it("reschedules an earlier alarm after an edit and clears at 24 hours of inactivity", () => {
    const core = new UserStateCore(new MapKv());
    core.updateDraft(100, { customerId: "a" });
    core.updateDraft(200, { customerId: "b" });
    expect(core.onAlarm(100 + draftIdleMs)).toEqual({ cleared: false, nextAlarmAt: 200 + draftIdleMs });
    expect(core.onAlarm(200 + draftIdleMs)).toEqual({ cleared: true, nextAlarmAt: null });
    expect(core.getDraft()).toBeNull();
  });

  it("refills one slot when the oldest write leaves the rolling minute", () => {
    const core = new UserStateCore(new MapKv());
    for (let n = 0; n < 20; n++) expect(core.take(n * 100).allowed).toBe(true);
    expect(core.take(59_900)).toMatchObject({ allowed: false, retryAfterSeconds: 1 });
    expect(core.take(60_000)).toEqual({ allowed: true, remaining: 0 });
    expect(core.take(60_000).allowed).toBe(false);
  });
});

describe("one object per company and user", () => {
  it("keeps a draft in the user's own object, apart from the same user ID in another company and from a colleague", async () => {
    const userId = crypto.randomUUID();
    const mine = userStateFor(exports.UserState, { orgId: "harbor", userId });
    await mine.updateDraft({ customerId: "harbor-customer", add: [{ productId: "tape", quantity: 3 }] });
    const sameUserElsewhere = userStateFor(exports.UserState, { orgId: "summit", userId });
    const colleague = userStateFor(exports.UserState, { orgId: "harbor", userId: crypto.randomUUID() });
    expect(await sameUserElsewhere.getDraft()).toBeNull();
    expect(await colleague.getDraft()).toBeNull();
    expect((await mine.getDraft())?.items).toEqual([{ productId: "tape", quantity: 3 }]);
    // Names are built only by the tenant helper, so they are exactly these two parts.
    expect(tenantObjectName({ orgId: "harbor", userId })).toBe(`org:harbor:user:${userId}`);
  });

  it("keeps the draft in storage when the object is evicted from memory", async () => {
    const name = tenantObjectName({ orgId: "harbor", userId: crypto.randomUUID() });
    const stub = exports.UserState.getByName(name);
    const added = await stub.updateDraft({ customerId: "harbor-customer", add: [{ productId: "tape", quantity: 1 }] });
    if (!added.ok) throw new Error("expected the draft to be saved");
    await evictDurableObject(stub);
    expect((await stub.getDraft())?.draftId).toBe(added.draft.draftId);
  });

  it("clears an idle draft when the real alarm runs, and sets the alarm when a draft is written", async () => {
    const name = tenantObjectName({ orgId: "harbor", userId: crypto.randomUUID() });
    const stub = exports.UserState.getByName(name);
    await stub.updateDraft({ customerId: "harbor-customer", add: [{ productId: "tape", quantity: 1 }] });
    // A draft was written, so an alarm is set for a day after it.
    expect(await runInDurableObject(stub, async (_instance, state) => await state.storage.getAlarm())).toBeGreaterThan(Date.now() + draftIdleMs - 60_000);
    // Make the draft look a day and a minute old, then run the alarm the way the platform would.
    await runInDurableObject(stub, (_instance, state) => {
      const stored = state.storage.kv.get<{ updatedAt: number }>("draft")!;
      state.storage.kv.put("draft", { ...stored, updatedAt: Date.now() - draftIdleMs - 60_000 });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).toBeNull();
  });
});
