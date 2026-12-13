import type { CompanyEventsClient } from "./company-events-client";
import type { FailureCategory } from "./company-events-core";
import type { CompanySql } from "./db";
import { eventTypes, pollParams, subscribeParams, unsubscribeParams } from "./events-contracts";
import { pollEvents, readCursor } from "./events-data";
import { checkCallbackUrl, CallbackUrlError, postSigned, safeEqual, subscriptionId } from "./events-webhook";
import { writeScope } from "./scopes";
import { insufficientScopeResponse } from "./token-checks";
import type { TenantContext } from "./tenant";

// The Events extension's client-initiated messages: events/list, events/poll, events/subscribe and
// events/unsubscribe. The MCP SDK has no runtime for them, so, like the Tasks gateway, they are answered here,
// after the token and the membership check, for the verified company and user. Everything else goes on to the SDK.
//
// Delivery modes: poll (the server holds no state for it) and webhook. Push (a long-lived events/stream request)
// is not offered: a Worker answers one request and goes away, and a stream would hold one open per subscriber.

const firstModernVersion = "2026-07-28";
const maxBody = 16 * 1024;
const eventMethods = new Set(["events/list", "events/poll", "events/subscribe", "events/unsubscribe"]);

/** The extension's own error codes, and the one for a Missing Required Client Capability. */
export const eventErrors = { invalidParams: -32602, notFound: -32023, forbidden: -32024, exhausted: -32025, unsupported: -32026, callback: -32027 } as const;

export class EventsError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Record<string, unknown>) { super(message); }
}

export interface EventsDeps {
  ctx: TenantContext;
  withCompany: CompanySql;
  subscriptions: CompanyEventsClient;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  /** The scopes of the caller's token. Listing and polling are reads; subscribing and unsubscribing (webhooks) are writes. */
  scopes: readonly string[];
  resourceMetadataUrl: string;
}

interface RpcRequest { jsonrpc: "2.0"; id: string | number; method: string; params?: unknown }
const isRpcRequest = (value: unknown): value is RpcRequest => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  return message.jsonrpc === "2.0" && typeof message.method === "string" && (typeof message.id === "string" || typeof message.id === "number");
};

const reply = (id: string | number, result: unknown) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...(result as object) } });
const failure = (id: string | number, code: number, message: string, data?: unknown, status = 200) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } }, { status });

export async function handleEventsRequest(request: Request, deps: EventsDeps): Promise<Response | null> {
  if (request.method !== "POST") return null;
  const version = request.headers.get("mcp-protocol-version");
  if (!version || version < firstModernVersion) return null;
  if (Number(request.headers.get("content-length") ?? 0) > maxBody) return null;
  let message: unknown;
  try {
    const text = await request.clone().text();
    if (text.length > maxBody) return null;
    message = JSON.parse(text);
  } catch { return null; }
  if (!isRpcRequest(message) || !eventMethods.has(message.method)) return null;
  const { id, method, params } = message;
  if (request.headers.get("mcp-method") !== method) return failure(id, -32020, "The Mcp-Method header does not match the request.", undefined, 400);
  if ((method === "events/subscribe" || method === "events/unsubscribe") && !deps.scopes.includes(writeScope)) {
    return insufficientScopeResponse([writeScope], deps.resourceMetadataUrl);
  }

  try {
    if (method === "events/list") return reply(id, { events: eventTypes });
    if (method === "events/poll") return reply(id, await poll(deps, params));
    if (method === "events/subscribe") return reply(id, await subscribe(deps, params));
    return reply(id, await unsubscribe(deps, params));
  } catch (error) {
    if (error instanceof EventsError) return failure(id, error.code, error.message, error.data);
    console.warn("Stockroom events request failed.");
    return failure(id, -32603, "The events request could not be completed. Try again.");
  }
}

function invalid(parsed: { success: false; error: { issues: Array<{ message: string; path: PropertyKey[] }> } }) {
  const issue = parsed.error.issues[0];
  return new EventsError(eventErrors.invalidParams, `Invalid params${issue ? `: ${issue.path.join(".") || "request"} ${issue.message}` : "."}`);
}

async function poll(deps: EventsDeps, params: unknown) {
  const input = pollParams.safeParse(params ?? {});
  if (!input.success) throw invalid(input);
  const cursor = readCursor(input.data.cursor);
  if (cursor === "invalid") throw new EventsError(eventErrors.invalidParams, "Invalid params: cursor was not issued by this server. Poll again with a null cursor.");
  return deps.withCompany((sql, orgId) => pollEvents(sql, orgId, {
    name: input.data.name, cursor, maxEvents: input.data.maxEvents ?? 20, maxAgeMs: input.data.maxAgeMs,
  }));
}

function callbackError(reason: FailureCategory) {
  return new EventsError(eventErrors.callback, "The callback endpoint could not be verified.", { reason });
}

/** The anti-flooding handshake: the endpoint must prove it wants these deliveries by echoing a nonce, signed with the client's own secret. */
async function verifyEndpoint(deps: EventsDeps, input: { url: string; secret: string; subscription: string }) {
  const challenge = [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const body = JSON.stringify({ type: "verification", challenge });
  const now = deps.now?.() ?? Date.now();
  const result = await postSigned(deps.fetch, {
    url: input.url, secret: input.secret, subscriptionId: input.subscription, body, now,
    messageId: `msg_verify_${challenge.slice(0, 16)}`,
  });
  if (!result.ok) throw callbackError(result.category);
  let echoed: unknown;
  try { echoed = (JSON.parse(result.body) as { challenge?: unknown }).challenge; } catch { echoed = undefined; }
  if (typeof echoed !== "string" || !safeEqual(echoed, challenge)) throw callbackError("challenge_failed");
}

async function subscribe(deps: EventsDeps, params: unknown) {
  const input = subscribeParams.safeParse(params ?? {});
  if (!input.success) throw invalid(input);
  const { name, delivery } = input.data;
  let url: URL;
  try { url = checkCallbackUrl(delivery.url); } catch (error) {
    throw new EventsError(eventErrors.invalidParams, `Invalid params: ${error instanceof CallbackUrlError ? error.message : "the callback URL is not allowed."}`);
  }
  const cursor = readCursor(input.data.cursor);
  if (cursor === "invalid") throw new EventsError(eventErrors.invalidParams, "Invalid params: cursor was not issued by this server.");
  const { ctx, subscriptions } = deps;
  const args = "{}";
  const id = await subscriptionId(ctx.userId, url.href, name, args);

  if (!await subscriptions.isVerified(ctx.userId, url.href)) {
    await verifyEndpoint(deps, { url: url.href, secret: delivery.secret, subscription: id });
    await subscriptions.markVerified(ctx.userId, url.href);
  }
  const outcome = await subscriptions.subscribe({ id, userId: ctx.userId, url: url.href, name, args, secret: delivery.secret, ttlMs: input.data.ttlMs });
  if (!outcome.ok) throw new EventsError(eventErrors.exhausted, "This company or user has reached the limit of webhook subscriptions.", { limit: outcome.limit, max: outcome.max });
  const newest = await deps.withCompany((sql, orgId) => pollEvents(sql, orgId, { cursor: null, maxEvents: 1 }));
  return {
    id, refreshBefore: new Date(outcome.refreshBefore).toISOString(), cursor: newest.cursor,
    // Webhook delivery starts now and does not replay. A client that asked to resume from an older position is told so.
    truncated: cursor !== null,
    ...(outcome.deliveryStatus ? { deliveryStatus: outcome.deliveryStatus } : {}),
  };
}

async function unsubscribe(deps: EventsDeps, params: unknown) {
  const input = unsubscribeParams.safeParse(params ?? {});
  if (!input.success) throw invalid(input);
  let url: URL;
  try { url = checkCallbackUrl(input.data.delivery.url); } catch { throw new EventsError(eventErrors.notFound, "No such subscription.", { kind: "subscription" }); }
  const id = await subscriptionId(deps.ctx.userId, url.href, input.data.name, "{}");
  // The key includes the caller, so another user's subscription, or another company's, is simply not found.
  if (!await deps.subscriptions.unsubscribe(id, deps.ctx.userId)) throw new EventsError(eventErrors.notFound, "No such subscription.", { kind: "subscription" });
  return {};
}

