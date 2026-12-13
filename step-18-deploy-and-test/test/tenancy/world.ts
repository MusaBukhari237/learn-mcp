import { PGlite } from "@electric-sql/pglite";
import { createMcpHandler } from "agents/mcp/server";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { rpcRequest } from "../rpc";
import { connectorRole } from "../../scripts/migration-runner";
import type { Connect, Connection } from "../../src/db";
import type { SettingsCache } from "../../src/company-settings";
import { deterministicEmbedder } from "../../src/embedder";
import { buildServer } from "../../src/server";
import type { TenantContext } from "../../src/tenant";
import { tenantDb } from "../../src/tenant-router";
import { userStateFor } from "../../src/user-state-client";
import type { ImportMessage } from "../../src/import-contracts";
import type { ImportProducer } from "../../src/import-tools";
import type { ReportApproval, ReportConfirmation, ReportParams } from "../../src/report-contracts";
import type { ReportWorkflow } from "../../src/report-tools";
import { handleTaskRequest } from "../../src/tasks-gateway";
import { companyEventsFor } from "../../src/company-events-client";
import { deliverEvent, publishEvents, type EventQueue } from "../../src/events-delivery";
import { handleEventsRequest } from "../../src/events-gateway";
import type { EventDelivery } from "../../src/events-contracts";
import { MemoryCompanyEvents } from "../company-events-fixture";
import { tasksExtension } from "../../src/tasks";
import { allScopes } from "../../src/scopes";
import type { Principal } from "../../src/tenant";
import { eventsExtension } from "../../src/events-contracts";
import { getSettings } from "../../src/company-settings";
import { MemoryUserStates } from "../user-state-fixture";
import { asOwner } from "../../scripts/local-database";
import { embedProducts, replaceDocument, splitRules } from "../../src/policies";
import { createDatabase, seedPolicies, seedSettings } from "../postgres/database";

// Two real Postgres databases in WebAssembly, wired the way the Worker wires Neon:
//   shared      -> HYPERDRIVE                 -> demo-harbor and demo-summit (row-level security keeps them apart)
//   dedicated-1 -> HYPERDRIVE_DEDICATED_1     -> demo-ridge, an enterprise company with its own database
// Tools run as the connector role, exactly as in production, through the same router.

/** An obviously fake key, long enough for the codec. Never a real secret. */
export const testConfirmationSecret = "test-confirmation-secret-not-real-000";
export const resourceMetadataUrl = "https://stockroom.test/.well-known/oauth-protected-resource/mcp";

export const harbor = "demo-harbor";
export const summit = "demo-summit";
export const ridge = "demo-ridge";
export const sharedOrgs = [harbor, summit];

export interface Person { orgId: string; userId: string; role: TenantContext["role"]; tier: TenantContext["tier"]; databaseBinding: string | null }

export const people = {
  harborAdmin: { orgId: harbor, userId: "user-harbor-admin", role: "admin", tier: "shared", databaseBinding: null },
  harborAdmin2: { orgId: harbor, userId: "user-harbor-admin-2", role: "admin", tier: "shared", databaseBinding: null },
  harborMember: { orgId: harbor, userId: "user-harbor-member", role: "member", tier: "shared", databaseBinding: null },
  summitAdmin: { orgId: summit, userId: "user-summit-admin", role: "owner", tier: "shared", databaseBinding: null },
  ridgeAdmin: { orgId: ridge, userId: "user-ridge-admin", role: "admin", tier: "enterprise", databaseBinding: "HYPERDRIVE_DEDICATED_1" },
} satisfies Record<string, Person>;

export class MapCache implements SettingsCache {
  readonly entries = new Map<string, string>();
  async get(key: string) { return this.entries.get(key) ?? null; }
  async put(key: string, value: string) { this.entries.set(key, value); }
  async delete(key: string) { this.entries.delete(key); }
}

/** A second shared-tier company, with its own IDs, so a leak between the two shared companies is visible. */
async function seedSummit(db: PGlite) {
  const org = summit;
  await db.query("INSERT INTO categories VALUES ($1, 'summit-camping', 'Camping')", [org]);
  await db.query("INSERT INTO customers VALUES ($1, 'summit-customer', 'Summit Outfitters', 'summit@example.com', 'Denver')", [org]);
  await db.query("INSERT INTO products VALUES ($1, 'summit-lantern', 'summit-camping', 'Camp lantern', 1500), ($1, 'summit-stove', 'summit-camping', 'Trail stove', 4200)", [org]);
  for (let n = 1; n <= 6; n++) {
    await db.query("INSERT INTO orders VALUES ($1, $2, 'summit-customer', $3::date)", [org, `summit-order-${n}`, `2026-0${n}-10`]);
    await db.query("INSERT INTO order_items VALUES ($1, $2, 1, $3, $4, $5)",
      [org, `summit-order-${n}`, n % 2 ? "summit-lantern" : "summit-stove", n, n % 2 ? 1500 : 4200]);
  }
}

/** A policy and product embeddings for the second shared company, in words neither demo company uses. */
async function seedSummitPolicy(db: PGlite) {
  const rules = splitRules("1. Summit guides may give hikers 25% off a tent hire for groups of ten or more.\n2. Lost lantern fees are waived for the first loss in a season.");
  const vectors = await deterministicEmbedder.embed(rules.map((rule) => rule.content));
  await asOwner(db)(summit, async (sql) => {
    await replaceDocument(sql, summit, "seed", { documentId: "hire-policy", title: "Hire policy" }, rules, vectors);
    await sql.query("UPDATE products SET description = 'Battery lantern for lighting a camp site at night.' WHERE org_id = $1 AND product_id = 'summit-lantern'", [summit]);
    await embedProducts(sql, summit, deterministicEmbedder);
  });
}

export async function createWorld() {
  const shared = await createDatabase({ demoOrgs: [harbor] });
  await seedSummit(shared);
  const dedicated = await createDatabase({ demoOrgs: [ridge] });
  await seedSettings(shared, sharedOrgs);
  await seedPolicies(shared, ["demo-harbor"]);
  await seedPolicies(dedicated, ["demo-ridge"]);
  await seedSummitPolicy(shared);
  await seedSettings(dedicated, [ridge]);

  const databases = new Map([["pglite://shared", shared], ["pglite://dedicated-1", dedicated]]);
  const reached: string[] = [];
  const connect: Connect = async (target) => {
    const db = databases.get(target);
    if (!db) throw new Error(`No such database: ${target}`);
    reached.push(target);
    await db.exec(`SET ROLE ${connectorRole}`);
    const connection: Connection = {
      query: (text, values) => db.query(text, values) as never,
      close: async () => { await db.exec("RESET ROLE"); },
    };
    return connection;
  };
  const env = {
    HYPERDRIVE: { connectionString: "pglite://shared" },
    HYPERDRIVE_DEDICATED_1: { connectionString: "pglite://dedicated-1" },
  };
  const cache = new MapCache();
  // The same rules as the real Durable Object, with a clock the tests can move, one object per company-and-user name.
  const clock = { now: Date.parse("2026-12-12T12:00:00Z") };
  const userStates = new MemoryUserStates(() => clock.now);
  const importMessages: ImportMessage[] = [];
  const importQueue: ImportProducer = {
    async sendBatch(batch) {
      for (const message of batch) importMessages.push(message.body);
    },
  };
  const reportInstances = new Map<string, ReportParams>();
  const reportEvents = new Map<string, ReportApproval>();
  /** The answers to "run this long report?" that reached a Workflow instance. */
  const confirmationEvents = new Map<string, ReportConfirmation>();
  /** Every Workflow instance that was terminated, and how many times each was started (an ID that exists is skipped). */
  const terminated = new Set<string>();
  const workflowFaults = { createFails: 0 };
  const reportWorkflow: ReportWorkflow = {
    async createBatch(jobs) {
      if (workflowFaults.createFails > 0) { workflowFaults.createFails -= 1; throw new Error("Workflow unavailable"); }
      for (const job of jobs) if (!reportInstances.has(job.id)) reportInstances.set(job.id, job.params);
    },
    async get(id) {
      if (!reportInstances.has(id)) throw new Error("Missing Workflow instance");
      return {
        status: async () => ({ status: terminated.has(id) ? "terminated" : "running" }),
        sendEvent: async ({ payload }) => {
          if ("confirmationId" in payload) confirmationEvents.set(id, payload); else reportEvents.set(id, payload);
        },
        terminate: async () => { terminated.add(id); },
      };
    },
  };
  /** People who have left their company, and people who were demoted to member. The tasks read these the way the Worker reads the member table. */
  const removed = new Set<string>();
  const demoted = new Set<string>();
  const authority = async (userId: string): Promise<Principal | null> => {
    if (removed.has(userId)) return null;
    const known = Object.values(people).find((person) => person.userId === userId);
    if (!known) return null;
    return { ...known, role: demoted.has(userId) ? "member" : known.role };
  };

  // ---- events (step 15): the subscription objects, the queue, and every webhook endpoint a test registers ----
  // The subscriptions follow their own clock, which tests keep on real time (the database stamps events with it).
  const eventClock = { now: Date.now() };
  const companyEvents = new MemoryCompanyEvents(() => eventClock.now);
  const eventMessages: EventDelivery[] = [];
  const queueFaults = { failNextSend: 0 };
  const eventQueue: EventQueue = {
    async sendBatch(batch) {
      if (queueFaults.failNextSend > 0) { queueFaults.failNextSend -= 1; throw new Error("Queue unavailable"); }
      for (const message of batch) eventMessages.push(message.body);
    },
  };
  /** What a client's webhook endpoint received, newest last. */
  const hookRequests: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  /** How an endpoint answers. The default answers a verification with its challenge and everything else with 200. */
  const hookBehaviour = new Map<string, (request: { url: string; headers: Record<string, string>; body: string }) => Response | Promise<Response>>();
  const hookFetch = async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const request = { url: input, headers, body: String(init.body ?? "") };
    hookRequests.push(request);
    if (url.hostname === "unreachable.hooks-proxy.com") throw Object.assign(new Error("connection refused"), { name: "TypeError" });
    const custom = hookBehaviour.get(url.hostname);
    if (custom) return custom(request);
    const parsed = JSON.parse(request.body) as { type?: string; challenge?: string };
    return parsed.type === "verification" ? Response.json({ challenge: parsed.challenge }) : new Response("ok");
  };
  const announceFor = (ctx: TenantContext) => async () => {
    try { await publishEvents(tenantDb(env, ctx, connect), companyEventsFor(companyEvents, ctx), eventQueue); } catch { /* the outbox keeps it */ }
  };
  const embedder = { ...deterministicEmbedder };

  /** Connects a real MCP client, as one person, to a server built the way the Worker builds it. */
  async function withClient<T>(person: Person, use: (client: Client) => Promise<T>) {
    const ctx: TenantContext = { ...person, requestId: crypto.randomUUID() };
    const server = buildServer({ ctx, withCompany: tenantDb(env, ctx, connect), cache, embedder, userState: userStateFor(userStates, ctx), importQueue, announce: announceFor(ctx), reportWorkflow, authority, confirmationSecret: testConfirmationSecret });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "tenancy-tests", version: "1.0.0" });
    await client.connect(clientSide);
    try {
      return await use(client);
    } finally {
      await client.close();
      await server.close();
    }
  }

  /**
   * One request in the 2026-07-28 shape, through the same createMcpHandler the Worker uses, as one person.
   * The in-memory client above speaks the older handshake, which has no cache hints; this one does.
   */
  async function rpc(person: Person, method: string, params: Record<string, unknown> = {}, capabilities: Record<string, unknown> = {}) {
    const ctx: TenantContext = { ...person, requestId: crypto.randomUUID() };
    const handler = createMcpHandler(() => buildServer({ ctx, withCompany: tenantDb(env, ctx, connect), cache, embedder, userState: userStateFor(userStates, ctx), importQueue, announce: announceFor(ctx), reportWorkflow, authority, confirmationSecret: testConfirmationSecret }), { route: "/mcp", corsOptions: false });
    const response = await handler.fetch(rpcRequest(method, params, 1, "https://stockroom.test", capabilities), {});
    const body = await response.json() as { result?: Record<string, any>; error?: { message: string; code?: number } }; // eslint-disable-line -- test helper reads many shapes
    return { status: response.status, result: body.result, error: body.error };
  }

  /** One Events-extension message (events/list, poll, subscribe, unsubscribe), through the gateway the Worker uses, as one person. */
  async function eventRpc(person: Person, method: string, params: Record<string, unknown> = {}, options: { headers?: Record<string, string> } = {}) {
    const ctx: TenantContext = { ...person, requestId: crypto.randomUUID() };
    const request = rpcRequest(method, params, 1, "https://stockroom.test", { extensions: { [eventsExtension]: {} } });
    for (const [name, value] of Object.entries(options.headers ?? {})) request.headers.set(name, value);
    const response = await handleEventsRequest(request, {
      ctx, withCompany: tenantDb(env, ctx, connect), subscriptions: companyEventsFor(companyEvents, ctx), fetch: hookFetch, now: () => eventClock.now,
      scopes: allScopes, resourceMetadataUrl,
    });
    if (!response) return null;
    const body = await response.json().catch(() => ({})) as { result?: Record<string, any>; error?: { code: number; message: string; data?: Record<string, any> } }; // eslint-disable-line -- test helper reads many shapes
    return { status: response.status, result: body.result, error: body.error };
  }

  /** Publishes a company's outbox the way the Worker does after an order and from its schedule. */
  const publish = (person: Person) => {
    const ctx: TenantContext = { ...person, requestId: crypto.randomUUID() };
    return publishEvents(tenantDb(env, ctx, connect), companyEventsFor(companyEvents, ctx), eventQueue);
  };

  /** Runs the queue consumer's logic for one message, as the Worker would. */
  const deliver = (message: EventDelivery) => deliverEvent({
    withCompany: tenantDb(env, { orgId: message.tenant.orgId, tier: message.tenant.orgId === ridge ? "enterprise" : "shared", databaseBinding: message.tenant.orgId === ridge ? "HYPERDRIVE_DEDICATED_1" : null }, connect),
    subscriptions: companyEventsFor(companyEvents, message.tenant),
    isMember: async (userId) => !removed.has(userId),
    fetch: hookFetch, now: () => eventClock.now,
  }, message);

  /**
   * One Tasks-extension message, through the same gateway the Worker puts in front of the MCP server, as one person.
   * By default the client declares the extension, as a Tasks-aware client does on every request.
   */
  async function taskRpc(person: Person, method: string, params: Record<string, unknown> = {}, options: { declares?: boolean; headers?: Record<string, string>; scopes?: readonly string[] } = {}) {
    const ctx: TenantContext = { ...person, requestId: crypto.randomUUID() };
    const withCompany = tenantDb(env, ctx, connect);
    const request = rpcRequest(method, params, 1, "https://stockroom.test", options.declares === false ? {} : { extensions: { [tasksExtension]: {} } });
    for (const [name, value] of Object.entries(options.headers ?? {})) request.headers.set(name, value);
    const response = await handleTaskRequest(request, {
      ctx, withCompany, workflow: reportWorkflow, isMember: async (userId) => !removed.has(userId), authority,
      scopes: options.scopes ?? allScopes, resourceMetadataUrl,
      currency: async () => (await getSettings(ctx, withCompany, cache)).settings.currency,
      userState: userStateFor(userStates, ctx),
    });
    if (!response) return null;
    const body = await response.json().catch(() => ({})) as { result?: Record<string, any>; error?: { code: number; message: string } }; // eslint-disable-line -- test helper reads many shapes
    return { status: response.status, result: body.result, error: body.error };
  }

  async function call(person: Person, name: string, args: Record<string, unknown> = {}) {
    return withClient(person, async (client) => {
      const result = await client.callTool({ name, arguments: args });
      return {
        isError: result.isError === true,
        data: result.structuredContent as Record<string, any> | undefined, // eslint-disable-line -- test helper reads many shapes
        text: JSON.stringify(result),
        content: result.content as Array<{ type: string; text?: string }>,
      };
    });
  }

  /**
   * A destructive tool called the way a client without forms calls it: the first call returns a summary and a token,
   * the user agrees, and the second call sends the token back with the same arguments.
   */
  async function confirmedCall(person: Person, name: string, args: Record<string, unknown> = {}) {
    const first = await call(person, name, args);
    const token = /confirmationToken: (\S+)/.exec(first.content.map((part) => part.text ?? "").join("\n"))?.[1];
    if (!token) return first;
    return call(person, name, { ...args, confirmationToken: token });
  }

  return {
    shared, dedicated, env, cache, embedder, reached, clock, userStates, importMessages, reportInstances, reportEvents, confirmationEvents,
    terminated, workflowFaults, removed, demoted, authority, connect, call, confirmedCall, withClient, rpc, taskRpc,
    companyEvents, eventClock, eventMessages, queueFaults, hookRequests, hookBehaviour, eventRpc, publish, deliver,
    databaseOf: (org: string) => (org === ridge ? dedicated : shared),
    close: async () => { await shared.close(); await dedicated.close(); },
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;
