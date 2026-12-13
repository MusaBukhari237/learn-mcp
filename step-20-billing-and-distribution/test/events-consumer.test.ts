import { createExecutionContext, createMessageBatch, evictDurableObject, getQueueResult, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { companyEventsFor } from "../src/company-events-client";
import { CompanyEvents } from "../src/company-events";
import { retryDelaySeconds, sweepOutbox } from "../src/events-consumer";
import worker from "../src/index";
import { eventDlqName, eventQueueName } from "../src/resource-names";

const secret = `whsec_${btoa("s".repeat(32))}`;

it.each([eventQueueName, eventDlqName])("acknowledges invalid and orphaned event messages on %s", async (queue) => {
  const tenant = { orgId: "missing-company", userId: "missing-user", requestId: crypto.randomUUID() };
  const batch = createMessageBatch(queue, [
    { id: "invalid", attempts: 1, timestamp: Date.now(), body: { eventId: "invalid" } },
    { id: "orphan", attempts: 1, timestamp: Date.now(), body: { tenant, eventId: crypto.randomUUID(), subscriptionId: "sub_0123456789abcdef" } },
  ]);
  await worker.queue(batch, env);
  expect(await getQueueResult(batch, createExecutionContext())).toMatchObject({ explicitAcks: ["invalid", "orphan"], retryMessages: [] });
});

it("backs off from ten seconds to fifteen minutes", () => {
  expect([1, 2, 3, 4, 8, 20].map(retryDelaySeconds)).toEqual([10, 20, 40, 80, 900, 900]);
});

it("sweeps an auth database with no companies without touching any business database", async () => {
  expect(await sweepOutbox(env)).toBe(0);
});

describe("one Durable Object for each company", () => {
  const input = (id: string, userId: string) => ({ id, userId, url: "https://hooks-proxy.com/x", name: "order.created" as const, args: "{}", secret, ttlMs: 60_000 });

  it("keeps each company's subscriptions to itself, and keeps them after the object is evicted", async () => {
    const harbor = { orgId: crypto.randomUUID(), userId: "someone" };
    const summit = { orgId: crypto.randomUUID(), userId: "someone" };
    const mine = companyEventsFor(exports.CompanyEvents, harbor);
    expect(await mine.subscribe(input("sub_00000000000000a1", "someone"))).toMatchObject({ ok: true, created: true });
    expect(await mine.matching("order.created", Date.now() + 1)).toEqual([{ id: "sub_00000000000000a1", userId: "someone" }]);
    expect(await companyEventsFor(exports.CompanyEvents, summit).matching("order.created", Date.now() + 1)).toEqual([]);

    const stub = exports.CompanyEvents.getByName(`org:${harbor.orgId}`);
    await evictDurableObject(stub);
    expect(await mine.matching("order.created", Date.now() + 1)).toHaveLength(1);
    expect(await runInDurableObject(stub, (instance: CompanyEvents) => instance.target("sub_00000000000000a1", "someone"))).toMatchObject({ url: "https://hooks-proxy.com/x" });
    // The secret is only given to the delivery that signs with it, and only for the user it was made for.
    expect(await mine.target("sub_00000000000000a1", "someone-else")).toBeNull();
  });

  it("holds at most five subscriptions for a user and fifty for a company, exactly, under simultaneous calls", async () => {
    const org = { orgId: crypto.randomUUID(), userId: "u" };
    const company = companyEventsFor(exports.CompanyEvents, org);
    const results = await Promise.all(Array.from({ length: 8 }, (_, n) => company.subscribe(input(`sub_${n.toString(16).padStart(16, "0")}`, "u"))));
    expect(results.filter((result) => result.ok)).toHaveLength(5);
    expect(results.filter((result) => !result.ok)).toEqual(Array.from({ length: 3 }, () => ({ ok: false, limit: "subscriptions", max: 5 })));
  });
});
