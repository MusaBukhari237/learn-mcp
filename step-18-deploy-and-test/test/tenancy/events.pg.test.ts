import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { suspendAfterFailures } from "../../src/company-events-core";
import { eventTypes } from "../../src/events-contracts";
import { signWebhook } from "../../src/events-webhook";
import { createWorld, people, type Person, type World } from "./world";

// The Events extension on a real Postgres in WebAssembly: the outbox, poll, webhook subscriptions, publishing and delivery.
// A company must never receive another company's events, a person who left must never receive anyone's, and a slow or
// broken client must never stand in the way of saving an order.

let world: World;
const harbor = people.harborAdmin;
const harborMember = people.harborMember;
const summit = people.summitAdmin;
const ridge = people.ridgeAdmin;
const secret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const other = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;
const hook = (host = "hooks-proxy.com", path = "/mcp-events") => `https://${host}${path}`;
const tape = { productId: "harbor-tape", quantity: 1 };
const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
let day = 0;
/** A new order date in a month nothing else uses, so the monthly target is only crossed on purpose. */
const nextDay = () => `2091-${String(1 + Math.floor(day / 27)).padStart(2, "0")}-${String(1 + (day++ % 27)).padStart(2, "0")}`;

beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });
beforeEach(() => {
  // The DO and the database must agree on the time of day, so the clock follows the real one.
  world.eventClock.now = Date.now();
  world.eventMessages.length = 0;
  world.hookRequests.length = 0;
  world.hookBehaviour.clear();
  world.removed.clear();
  world.queueFaults.failNextSend = 0;
});

const itemFor = (person: Person) => (person.orgId === "demo-summit" ? { productId: "summit-lantern", quantity: 1 } : tape);
async function order(person: Person, orderedOn = nextDay(), items = [itemFor(person)], customerId = person.orgId === "demo-harbor" ? "harbor-customer" : "summit-customer") {
  world.clock.now += 61_000; // a fresh write-limit window for each order
  const result = await world.call(person, "create_order", { customerId, orderedOn, items });
  expect(result.isError).toBe(false);
  return result.data as { orderId: string; totalCents: string };
}
async function ask(person: Person, method: string, params: Record<string, unknown> = {}, options?: Parameters<World["eventRpc"]>[3]) {
  const answer = await world.eventRpc(person, method, params, options);
  if (!answer) throw new Error(`${method} was not answered by the gateway`);
  return answer;
}
const poll = (person: Person, name: string, cursor: string | null, extra: Record<string, unknown> = {}) =>
  ask(person, "events/poll", { name, cursor, ...extra });
const start = async (person: Person, name = "order.created") => (await poll(person, name, null)).result!.cursor as string;
const outbox = async (orgId: string) => (await world.shared.query<Record<string, any>>("SELECT * FROM event_outbox WHERE org_id = $1 ORDER BY seq", [orgId])).rows; // eslint-disable-line -- test helper reads rows
async function subscribe(person: Person, url = hook(), name = "order.created", secretValue = secret) {
  const answer = await ask(person, "events/subscribe", { name, delivery: { mode: "webhook", url, secret: secretValue } });
  expect(answer.error).toBeUndefined();
  return answer.result!;
}

describe("what is announced", () => {
  it("lists two event types, offering poll and webhook and no push", async () => {
    const listed = (await ask(harbor, "events/list")).result!;
    expect(listed.events.map((event: { name: string }) => event.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of listed.events) {
      expect(event.delivery).toEqual(["poll", "webhook"]);
      expect(event.inputSchema).toMatchObject({ type: "object" });
      expect(event.payloadSchema.type).toBe("object");
    }
    expect(eventTypes).toHaveLength(2);
  });

  it("writes order.created with the order, in the same transaction, and carries the caller's envelope", async () => {
    const before = (await outbox("demo-harbor")).length;
    const saved = await order(harborMember);
    const rows = (await outbox("demo-harbor")).slice(before);
    const created = rows.filter((row) => row.name === "order.created");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      org_id: "demo-harbor", user_id: harborMember.userId, dedupe_key: `order:${saved.orderId}`,
      data: { orderId: saved.orderId, totalMinor: saved.totalCents, customerName: expect.any(String), orderedOn: expect.stringMatching(/^2091-/) },
    });
    expect(created[0]!.request_id).toMatch(/^[0-9a-f-]{36}$/);
    // Only IDs, an amount and a business name: no e-mail or city of the customer.
    expect(JSON.stringify(created[0]!.data)).not.toMatch(/@|Nowhere|Seattle/);
  });

  it("writes no event for an order that is rolled back", async () => {
    const before = (await outbox("demo-harbor")).length;
    const failed = await world.call(harbor, "create_order", { customerId: "harbor-customer", orderedOn: nextDay(), items: [tape, { productId: "ridge-tape", quantity: 1 }] });
    expect(failed.isError).toBe(true);
    expect(await outbox("demo-harbor")).toHaveLength(before);
  });

  it("announces a submitted draft once, and a repeated submit not at all", async () => {
    const person: Person = { ...harborMember, userId: "draft-event-user" };
    await world.call(person, "add_to_draft", { customerId: "harbor-customer", orderedOn: nextDay(), items: [tape] });
    const before = (await outbox("demo-harbor")).length;
    const first = await world.call(person, "submit_draft");
    expect(first.isError).toBe(false);
    expect((await outbox("demo-harbor")).length).toBe(before + 1);
    expect((await world.call(person, "submit_draft")).isError).toBe(true); // the draft is gone, and nothing more is written
    expect((await outbox("demo-harbor")).length).toBe(before + 1);
  });

  it("announces the month's target once for each month and target, and again if the target changes", async () => {
    await world.shared.query("UPDATE company_playbooks SET monthly_target_cents = 2000 WHERE org_id = 'demo-harbor'");
    const month = "2092-05";
    const threshold = async () => (await outbox("demo-harbor")).filter((row) => row.name === "sales.threshold_reached" && row.data.month === month);
    const price = Number((await order(harbor, `${month}-02`)).totalCents);
    expect(price).toBeLessThan(2000 * 5);
    while ((await threshold()).length === 0) await order(harbor, `${month}-03`);
    const [first] = await threshold();
    expect(first!.data).toMatchObject({ month, thresholdMinor: "2000", totalMinor: expect.stringMatching(/^\d+$/) });
    expect(BigInt(first!.data.totalMinor)).toBeGreaterThanOrEqual(2000n);
    await order(harbor, `${month}-04`);
    expect(await threshold()).toHaveLength(1);
    await world.shared.query("UPDATE company_playbooks SET monthly_target_cents = 2001 WHERE org_id = 'demo-harbor'");
    await order(harbor, `${month}-05`);
    expect((await threshold()).map((row) => row.data.thresholdMinor)).toEqual(["2000", "2001"]);
    await world.shared.query("UPDATE company_playbooks SET monthly_target_cents = 80000 WHERE org_id = 'demo-harbor'");
  });
});

describe("poll", () => {
  it("starts from now, then returns every event once, oldest first, in pages", async () => {
    const cursor = await start(harbor);
    const a = await order(harbor);
    const b = await order(harbor);
    const c = await order(harbor);
    const first = (await poll(harbor, "order.created", cursor, { maxEvents: 2 })).result!;
    expect(first.events.map((event: { data: { orderId: string } }) => event.data.orderId)).toEqual([a.orderId, b.orderId]);
    expect(first).toMatchObject({ hasMore: true, truncated: false, resultType: "complete" });
    const second = (await poll(harbor, "order.created", first.cursor, { maxEvents: 2 })).result!;
    expect(second.events.map((event: { data: { orderId: string } }) => event.data.orderId)).toEqual([c.orderId]);
    expect(second.hasMore).toBe(false);
    const quiet = (await poll(harbor, "order.created", second.cursor)).result!;
    expect(quiet.events).toEqual([]);
    expect(quiet.cursor).toBe(second.cursor);
    expect(first.events[0]).toMatchObject({ name: "order.created", eventId: expect.stringMatching(/^[0-9a-f-]{36}$/), timestamp: expect.stringMatching(/Z$/) });
  });

  it("keeps each kind apart, and moves a quiet client's cursor past events it did not ask for", async () => {
    const cursor = await start(harbor, "sales.threshold_reached");
    await order(harbor);
    const quiet = (await poll(harbor, "sales.threshold_reached", cursor)).result!;
    expect(quiet.events).toEqual([]);
    expect(quiet.cursor).not.toBe(cursor);
  });

  it("never shows one company another's events, whatever cursor it sends", async () => {
    const harborCursor = await start(harbor);
    const summitCursor = await start(summit);
    const mine = await order(harbor);
    const theirs = await order(summit);
    const harborSees = (await poll(harbor, "order.created", harborCursor, { maxEvents: 50 })).result!.events.map((event: { data: { orderId: string } }) => event.data.orderId);
    const summitSees = (await poll(summit, "order.created", summitCursor, { maxEvents: 50 })).result!.events.map((event: { data: { orderId: string } }) => event.data.orderId);
    expect(harborSees).toContain(mine.orderId);
    expect(harborSees).not.toContain(theirs.orderId);
    expect(summitSees).toEqual([theirs.orderId]);
    // Another company's cursor, or the dedicated-database company's, shows nothing of Harbor's.
    expect((await poll(summit, "order.created", harborCursor, { maxEvents: 50 })).result!.events.map((event: { data: { orderId: string } }) => event.data.orderId)).toEqual([theirs.orderId]);
    expect((await poll(ridge, "order.created", harborCursor, { maxEvents: 50 })).result!.events).toEqual([]);
  });

  it("refuses a cursor this server did not issue, and an unknown event type", async () => {
    expect((await poll(harbor, "order.created", "not-a-cursor")).error).toMatchObject({ code: -32602 });
    expect((await poll(harbor, "order.deleted", null)).error).toMatchObject({ code: -32602 });
    expect((await ask(harbor, "events/poll", { name: "order.created", arguments: { customerId: "x" } })).error).toMatchObject({ code: -32602 });
  });

  it("says when events older than the replay window were skipped", async () => {
    const cursor = await start(harbor);
    const old = await order(harbor);
    const fresh = await order(harbor);
    await world.shared.query("UPDATE event_outbox SET occurred_at = now() - interval '9 days' WHERE org_id = 'demo-harbor' AND data->>'orderId' = $1", [old.orderId]);
    const result = (await poll(harbor, "order.created", cursor, { maxEvents: 50 })).result!;
    expect(result.events.map((event: { data: { orderId: string } }) => event.data.orderId)).toEqual([fresh.orderId]);
    expect(result.truncated).toBe(true);
    const bounded = (await poll(harbor, "order.created", cursor, { maxEvents: 50, maxAgeMs: 1000 })).result!;
    expect(bounded.truncated).toBe(true);
  });

  it("does not show a row whose transaction is still open", async () => {
    // The predicate every poll uses: a row is settled only when its transaction is older than every running one.
    await world.shared.exec("BEGIN");
    try {
      await world.shared.query(`INSERT INTO event_outbox (org_id, event_id, name, data, user_id, request_id, dedupe_key)
        VALUES ('demo-harbor', gen_random_uuid(), 'order.created', '{}', 'probe', gen_random_uuid(), 'open-transaction')`);
      const { rows } = await world.shared.query<{ settled: boolean }>(
        "SELECT txid < (pg_snapshot_xmin(pg_current_snapshot())::text)::bigint AS settled FROM event_outbox WHERE dedupe_key = 'open-transaction'");
      expect(rows).toEqual([{ settled: false }]);
    } finally {
      await world.shared.exec("ROLLBACK");
    }
  });
});

describe("the fallback tool", () => {
  it("returns the same events newest first with a cursor, then only what is new", async () => {
    const first = await order(harbor);
    const second = await order(harbor);
    const recent = await world.call(harbor, "list_recent_events", { name: "order.created", limit: 2 });
    expect(recent.data!.events.map((event: { data: { orderId: string } }) => event.data.orderId)).toEqual([second.orderId, first.orderId]);
    expect(recent.text).toContain("newest first");
    expect(recent.text).toContain("list_orders");
    const third = await order(harbor);
    const news = await world.call(harbor, "list_recent_events", { after: recent.data!.cursor });
    expect(news.data!.events.map((event: { data: { orderId: string } }) => event.data.orderId)).toContain(third.orderId);
    expect(news.data!.events.map((event: { data: { orderId: string } }) => event.data.orderId)).not.toContain(second.orderId);
    expect((await world.call(harbor, "list_recent_events", { after: news.data!.cursor })).text).toContain("Nothing new.");
    expect((await world.call(harbor, "list_recent_events", { after: "nope" })).isError).toBe(true);
  });

  it("shows a company only its own events, and points the model at the next tool for a threshold", async () => {
    const mine = await order(harbor);
    const theirs = await order(summit);
    const ids = (await world.call(summit, "list_recent_events", { limit: 20 })).data!.events.map((event: { data: { orderId?: string } }) => event.data.orderId);
    expect(ids).toContain(theirs.orderId);
    expect(ids).not.toContain(mine.orderId);
    await world.shared.query(`INSERT INTO company_playbooks (org_id, monthly_target_cents, updated_by) VALUES ('demo-summit', 1, 'test')
      ON CONFLICT (org_id) DO UPDATE SET monthly_target_cents = 1`);
    await order(summit, "2093-01-05");
    const text = (await world.call(summit, "list_recent_events", { name: "sales.threshold_reached" })).text;
    expect(text).toContain("generate_sales_report with from and to 2093-01");
    // A customer's name is quoted: it is data from the records.
    const listed = await world.call(summit, "list_recent_events", { name: "order.created", limit: 1 });
    expect(listed.content.map((part) => part.text).join(String.fromCharCode(10))).toMatch(/for "[^"]+" on/);
  });
});

describe("webhook subscriptions", () => {
  it("verifies the endpoint with a signed challenge, then subscribes with a stable ID and a one-hour grant", async () => {
    const result = await subscribe(harbor);
    expect(result.id).toMatch(/^sub_[0-9a-f]{16}$/);
    expect(Date.parse(result.refreshBefore) - world.eventClock.now).toBe(60 * 60 * 1000);
    expect(result.truncated).toBe(false);
    expect(result.cursor).toMatch(/^evt1\./);
    expect(world.hookRequests).toHaveLength(1);
    const verification = world.hookRequests[0]!;
    expect(JSON.parse(verification.body)).toMatchObject({ type: "verification", challenge: expect.stringMatching(/^[0-9a-f]{48}$/) });
    expect(verification.headers["x-mcp-subscription-id"]).toBe(result.id);
    const { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": signature } = verification.headers;
    expect(signature).toBe(await signWebhook(secret, id!, Number(timestamp), verification.body));

    // The same key again refreshes the grant, replaces the secret, asks nothing of the endpoint, and reports delivery.
    world.hookRequests.length = 0;
    world.eventClock.now += 10 * 60 * 1000;
    const again = await subscribe(harbor, hook(), "order.created", other);
    expect(again.id).toBe(result.id);
    expect(world.hookRequests).toHaveLength(0);
    expect(Date.parse(again.refreshBefore) - world.eventClock.now).toBe(60 * 60 * 1000);
    expect(again.deliveryStatus).toMatchObject({ active: true, lastError: null });
    expect((await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url: hook() } })).result).toMatchObject({ resultType: "complete" });
  });

  it.each([
    ["plain http", "http://hooks-proxy.com/x"],
    ["localhost", "https://localhost/x"],
    ["a loopback address", "https://127.0.0.1/x"],
    ["a loopback address written as a number", "https://2130706433/x"],
    ["a loopback address written in hex", "https://0x7f.1/x"],
    ["a private address", "https://10.1.2.3/x"],
    ["a private address in 192.168", "https://192.168.0.10/x"],
    ["the cloud metadata address", "https://169.254.169.254/latest/meta-data"],
    ["IPv6 loopback", "https://[::1]/x"],
    ["IPv6 unique local", "https://[fd00::1]/x"],
    ["IPv4 inside IPv6", "https://[::ffff:127.0.0.1]/x"],
    ["a name with no dot", "https://intranet/x"],
    ["an internal name", "https://billing.internal/x"],
    ["a .local name", "https://printer.local/x"],
    ["credentials in the URL", "https://user:pass@hooks-proxy.com/x"],
    ["a non-standard port", "https://hooks-proxy.com:8443/x"],
    ["a fragment", "https://hooks-proxy.com/x#top"],
    ["not a URL at all", "hooks-proxy.com"],
  ])("refuses %s as a callback and contacts nothing", async (_label, url) => {
    const answer = await ask(harbor, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url, secret } });
    expect(answer.error).toMatchObject({ code: -32602 });
    expect(world.hookRequests).toHaveLength(0);
  });

  it("accepts a public IPv4 address and a public IPv6 address", async () => {
    expect((await ask(harbor, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://93.184.216.34/x", secret } })).error).toBeUndefined();
    expect((await ask(harbor, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://[2606:2800:220:1:248:1893:25c8:1946]/x", secret } })).error).toBeUndefined();
    await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url: "https://93.184.216.34/x" } });
    await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url: "https://[2606:2800:220:1:248:1893:25c8:1946]/x" } });
  });

  it("refuses a secret that is not whsec_ and base64, and a method the SDK serves", async () => {
    for (const bad of ["plain", "whsec_short", `whsec_${"!".repeat(40)}`]) {
      expect((await ask(harbor, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: hook(), secret: bad } })).error).toMatchObject({ code: -32602 });
    }
    expect(await world.eventRpc(harbor, "tools/list", {})).toBeNull();
  });

  it("does not subscribe an endpoint that cannot prove it wants the events", async () => {
    world.hookBehaviour.set("silent.hooks-proxy.com", () => Response.json({ challenge: "wrong" }));
    world.hookBehaviour.set("redirect.hooks-proxy.com", () => new Response(null, { status: 302, headers: { location: "https://169.254.169.254/" } }));
    world.hookBehaviour.set("broken.hooks-proxy.com", () => new Response("no", { status: 500 }));
    const reasons: Array<[string, string]> = [["silent", "challenge_failed"], ["redirect", "http_4xx"], ["broken", "http_5xx"], ["unreachable", "connection_refused"]];
    for (const [name, reason] of reasons) {
      const answer = await ask(harbor, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: hook(`${name}.hooks-proxy.com`), secret } });
      expect(answer.error).toMatchObject({ code: -32027, data: { reason } });
    }
    // The redirect was not followed: only the first address was ever contacted.
    expect(world.hookRequests.map((request) => new URL(request.url).hostname)).not.toContain("169.254.169.254");
    expect(world.companyEvents.coreFor("org:demo-harbor").count(world.eventClock.now)).toBe(0);
  });

  it("limits each user to five subscriptions and says which limit", async () => {
    const person: Person = { ...harborMember, userId: "many-hooks-user" };
    for (let n = 1; n <= 5; n++) await subscribe(person, hook("hooks-proxy.com", `/n${n}`));
    const sixth = await ask(person, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: hook("hooks-proxy.com", "/n6"), secret } });
    expect(sixth.error).toMatchObject({ code: -32025, data: { limit: "subscriptions", max: 5 } });
    expect(await subscribe(person, hook("hooks-proxy.com", "/n1"))).toMatchObject({ resultType: "complete" }); // a refresh is not a new one
    for (let n = 1; n <= 5; n++) await ask(person, "events/unsubscribe", { name: "order.created", delivery: { url: hook("hooks-proxy.com", `/n${n}`) } });
  });

  it("keeps subscriptions apart by person and by company, and answers 'not found' for anyone else's", async () => {
    const mine = await subscribe(harbor, hook("shared.hooks-proxy.com"));
    const theirs = await subscribe(summit, hook("shared.hooks-proxy.com"));
    const teammate = await subscribe(harborMember, hook("shared.hooks-proxy.com"));
    expect(new Set([mine.id, theirs.id, teammate.id]).size).toBe(3);
    const gone = { name: "order.created", delivery: { url: hook("shared.hooks-proxy.com") } };
    expect((await ask(ridge, "events/unsubscribe", gone)).error).toMatchObject({ code: -32023, data: { kind: "subscription" } });
    expect((await ask(harbor, "events/unsubscribe", gone)).result).toBeDefined();
    expect((await ask(harbor, "events/unsubscribe", gone)).error).toMatchObject({ code: -32023 });
    expect(world.companyEvents.names).toEqual(expect.arrayContaining(["org:demo-harbor", "org:demo-summit"]));
    expect(world.companyEvents.names.every((name) => /^org:[A-Za-z0-9_-]+$/.test(name))).toBe(true);
    await ask(summit, "events/unsubscribe", gone);
    await ask(harborMember, "events/unsubscribe", gone);
  });
});

describe("publishing and delivery", () => {
  async function listener(person: Person = harbor, url = hook("deliver.hooks-proxy.com")) {
    const sub = await subscribe(person, url);
    world.hookRequests.length = 0;
    await wait();
    return sub.id as string;
  }

  it("publishes an order's event to its subscribers, with the tenant envelope, once, and marks it published", async () => {
    const id = await listener();
    const saved = await order(harborMember);
    expect(world.eventMessages).toHaveLength(1);
    const [message] = world.eventMessages;
    expect(message).toMatchObject({ subscriptionId: id, tenant: { orgId: "demo-harbor", userId: harbor.userId, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
    const rows = await outbox("demo-harbor");
    expect(rows.find((row) => row.event_id === message!.eventId)).toMatchObject({ published_at: expect.anything(), data: { orderId: saved.orderId } });
    expect(await world.publish(harbor)).toBe(0); // nothing is published twice
    expect(world.eventMessages).toHaveLength(1);
    await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url: hook("deliver.hooks-proxy.com") } });
  });

  it("signs a delivery the Standard Webhooks way, with an ID that is the same on every retry", async () => {
    const id = await listener();
    await order(harbor);
    const [message] = world.eventMessages;
    expect(await world.deliver(message!)).toBe("delivered");
    expect(await world.deliver(message!)).toBe("delivered"); // a duplicate delivery of the same message
    expect(world.hookRequests).toHaveLength(2);
    const [first, second] = world.hookRequests;
    expect(first!.headers["webhook-id"]).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(second!.headers["webhook-id"]).toBe(first!.headers["webhook-id"]); // so a receiver ignores the copy
    expect(first!.body).toBe(second!.body);
    expect(first!.headers["x-mcp-subscription-id"]).toBe(id);
    expect(first!.headers["webhook-signature"]).toBe(await signWebhook(secret, first!.headers["webhook-id"]!, Number(first!.headers["webhook-timestamp"]), first!.body));
    expect(JSON.parse(first!.body)).toMatchObject({ eventId: message!.eventId, name: "order.created", cursor: expect.stringMatching(/^evt1\./), data: { orderId: expect.any(String) } });
    const receiver = new Set(world.hookRequests.map((request) => request.headers["webhook-id"]));
    expect(receiver.size).toBe(1);
    await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url: hook("deliver.hooks-proxy.com") } });
  });

  it("does not wait for a client: saving an order contacts no webhook at all", async () => {
    await listener();
    world.hookBehaviour.set("deliver.hooks-proxy.com", () => new Promise<Response>(() => undefined)); // never answers
    const started = Date.now();
    await order(harbor);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(world.hookRequests).toHaveLength(0);
    expect(world.eventMessages).toHaveLength(1);
    await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url: hook("deliver.hooks-proxy.com") } });
  });

  it("keeps an event whose send failed, and sends it the next time, never twice", async () => {
    await listener();
    world.queueFaults.failNextSend = 1;
    const saved = await order(harbor); // the order is saved, and so is its event
    expect(world.eventMessages).toHaveLength(0);
    const waiting = (await outbox("demo-harbor")).filter((row) => row.published_at === null && row.data.orderId === saved.orderId);
    expect(waiting).toHaveLength(1);
    expect(await world.publish(harbor)).toBeGreaterThanOrEqual(1);
    expect(world.eventMessages.filter((message) => message.eventId === waiting[0]!.event_id)).toHaveLength(1);
    expect(await world.publish(harbor)).toBe(0);
    await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url: hook("deliver.hooks-proxy.com") } });
  });

  it("does not send a new subscriber what happened before it subscribed", async () => {
    world.queueFaults.failNextSend = 1;
    const before = await order(harbor); // saved and waiting in the outbox
    await wait(30);
    world.eventClock.now = Date.now(); // the subscription starts now, after the order above
    await listener();
    await wait(30);
    const after = await order(harbor);
    await world.publish(harbor);
    const delivered = world.eventMessages.map((message) => message.eventId);
    const rows = await outbox("demo-harbor");
    expect(delivered).toContain(rows.find((row) => row.data.orderId === after.orderId)!.event_id);
    expect(delivered).not.toContain(rows.find((row) => row.data.orderId === before.orderId)!.event_id);
    await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url: hook("deliver.hooks-proxy.com") } });
  });

  it("never delivers one company's event to another company's subscriber", async () => {
    await listener(summit, hook("summit.hooks-proxy.com"));
    await order(harbor);
    expect(world.eventMessages).toEqual([]);
    // A message forged for a Summit subscriber that names a Harbor event finds no such event for Summit, and sends nothing.
    const harborEvent = (await outbox("demo-harbor")).at(-1)!;
    const summitSub = world.companyEvents.coreFor("org:demo-summit").matching(world.eventClock.now, "order.created", Date.now())[0]!;
    const forged = { tenant: { orgId: "demo-summit", userId: summit.userId, requestId: crypto.randomUUID() }, eventId: harborEvent.event_id, subscriptionId: summitSub.id };
    expect(await world.deliver(forged)).toBe("dropped");
    // A message that names Summit's subscription under Harbor's company finds no such subscription.
    const crossed = { tenant: { orgId: "demo-harbor", userId: harbor.userId, requestId: crypto.randomUUID() }, eventId: harborEvent.event_id, subscriptionId: summitSub.id };
    expect(await world.deliver(crossed)).toBe("dropped");
    expect(world.hookRequests).toHaveLength(0);
    await ask(summit, "events/unsubscribe", { name: "order.created", delivery: { url: hook("summit.hooks-proxy.com") } });
  });

  it("drops a subscriber who left the company, with their subscriptions, before anything is sent", async () => {
    const id = await listener(harborMember);
    await order(harbor);
    const [message] = world.eventMessages;
    expect(message!.tenant.userId).toBe(harborMember.userId);
    world.removed.add(harborMember.userId);
    expect(await world.deliver(message!)).toBe("dropped");
    expect(world.hookRequests).toHaveLength(0);
    expect(world.companyEvents.coreFor("org:demo-harbor").target(world.eventClock.now, id, harborMember.userId)).toBeNull();
    world.removed.clear();
    world.eventMessages.length = 0;
    await order(harbor);
    expect(world.eventMessages).toEqual([]); // and nothing more is queued for it
  });

  it("checks the callback again at delivery time, whatever was stored", async () => {
    const core = world.companyEvents.coreFor("org:demo-harbor");
    core.subscribe(world.eventClock.now, { id: "sub_00000000deadbeef", userId: harbor.userId, url: "https://169.254.169.254/latest", name: "order.created", args: "{}", secret, ttlMs: 60_000 });
    await wait();
    await order(harbor);
    const message = world.eventMessages.find((entry) => entry.subscriptionId === "sub_00000000deadbeef")!;
    expect(message).toBeDefined();
    expect(await world.deliver(message)).toBe("dropped");
    expect(world.hookRequests).toHaveLength(0);
    expect(core.count(world.eventClock.now)).toBe(0);
  });

  it("retries a failing endpoint, suspends it after repeated failures, and resumes when the client refreshes", async () => {
    const url = hook("flaky.hooks-proxy.com");
    const id = await listener(harbor, url);
    world.hookBehaviour.set("flaky.hooks-proxy.com", () => new Response("no", { status: 503 }));
    await order(harbor);
    const message = world.eventMessages.find((entry) => entry.subscriptionId === id)!;
    for (let n = 0; n < suspendAfterFailures; n++) expect(await world.deliver(message)).toBe("retry");
    const core = world.companyEvents.coreFor("org:demo-harbor");
    expect(core.matching(world.eventClock.now, "order.created", Date.now() + 1000).map((entry) => entry.id)).not.toContain(id);
    expect(await world.deliver(message)).toBe("dropped"); // suspended: no further attempts
    const refreshed = await subscribe(harbor, url);
    expect(refreshed.deliveryStatus).toMatchObject({ active: false, lastError: "http_5xx" });
    world.hookBehaviour.delete("flaky.hooks-proxy.com");
    expect(await world.deliver(message)).toBe("delivered");
    await ask(harbor, "events/unsubscribe", { name: "order.created", delivery: { url } });
  });

  it("expires a subscription that is not refreshed", async () => {
    const url = hook("expiring.hooks-proxy.com");
    await listener(harbor, url);
    world.eventClock.now += 2 * 60 * 60 * 1000;
    expect(world.companyEvents.coreFor("org:demo-harbor").matching(world.eventClock.now, "order.created", Date.now() + 1000)).toEqual([]);
  });
});
