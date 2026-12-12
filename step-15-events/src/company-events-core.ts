import type { SyncKv } from "./user-state-core";
import type { EventName } from "./events-contracts";

// The webhook subscriptions of one company. There is one Durable Object for the whole company (named
// org:<orgId>), and this is its logic, plain code over a small synchronous key-value interface so the object
// and the unit tests run the same rules. Synchronous on purpose: a read and the write that depends on it
// cannot be separated by another call, which keeps the limits exact.
//
// Why one object for the company and not one for each user: an event belongs to the company, and a
// publisher must find every member who listens for it. With one object per user it would have to know
// which users to ask. Here it asks one place. The cost is that one object holds every member's
// subscriptions, so the number is capped (below), and a subscription is owned by the user who made it.

export const defaultTtlMs = 60 * 60 * 1000;
export const maxTtlMs = 24 * 60 * 60 * 1000;
export const maxPerUser = 5;
export const maxPerCompany = 50;
/** After this many deliveries in a row fail, delivery is suspended until the client refreshes the subscription. */
export const suspendAfterFailures = 8;
/** An endpoint that answered a verification challenge stays verified for this long. */
export const verificationMs = 24 * 60 * 60 * 1000;

export type FailureCategory = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

export interface Subscription {
  id: string;
  userId: string;
  url: string;
  name: EventName;
  /** The canonical JSON of the subscription's arguments. This event type takes none, so it is "{}". */
  args: string;
  /** The client's signing secret. It is only ever used to sign a delivery, and never returned or logged. */
  secret: string;
  createdAt: number;
  refreshBefore: number;
  lastDeliveryAt: number | null;
  lastError: FailureCategory | null;
  failedSince: number | null;
  failures: number;
}

export interface DeliveryStatus { active: boolean; lastDeliveryAt: string | null; lastError: FailureCategory | null; failedSince?: string }
export type SubscribeOutcome =
  | { ok: true; id: string; refreshBefore: number; created: boolean; deliveryStatus: DeliveryStatus | null }
  | { ok: false; limit: "subscriptions"; max: number };

const subsKey = "subscriptions";
const verifiedKey = "verified";
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export class CompanyEventsCore {
  constructor(private readonly kv: SyncKv) {}

  private read(now: number): Record<string, Subscription> {
    const all = this.kv.get<Record<string, Subscription>>(subsKey) ?? {};
    const live = Object.fromEntries(Object.entries(all).filter(([, sub]) => sub.refreshBefore > now));
    return live;
  }
  private write(subs: Record<string, Subscription>) { this.kv.put(subsKey, subs); }

  isVerified(userId: string, url: string, now: number) {
    return (this.kv.get<Record<string, number>>(verifiedKey) ?? {})[`${userId}\n${url}`]! > now;
  }
  markVerified(userId: string, url: string, now: number) {
    const entries = Object.entries(this.kv.get<Record<string, number>>(verifiedKey) ?? {}).filter(([, until]) => until > now);
    this.kv.put(verifiedKey, Object.fromEntries([...entries, [`${userId}\n${url}`, now + verificationMs]]));
  }

  subscribe(now: number, input: { id: string; userId: string; url: string; name: EventName; args: string; secret: string; ttlMs: number | null | undefined }): SubscribeOutcome {
    const subs = this.read(now);
    const grant = Math.min(input.ttlMs ?? defaultTtlMs, maxTtlMs);
    const existing = subs[input.id];
    if (existing) {
      // The key (user, URL, event, arguments) is the same: refresh the lifetime, replace the secret, resume delivery.
      const refreshed: Subscription = { ...existing, secret: input.secret, refreshBefore: now + grant };
      const status = this.status(existing, now);
      subs[input.id] = { ...refreshed, failures: 0, failedSince: null, lastError: null };
      this.write(subs);
      return { ok: true, id: input.id, refreshBefore: refreshed.refreshBefore, created: false, deliveryStatus: status };
    }
    const mine = Object.values(subs).filter((sub) => sub.userId === input.userId).length;
    if (mine >= maxPerUser) return { ok: false, limit: "subscriptions", max: maxPerUser };
    if (Object.keys(subs).length >= maxPerCompany) return { ok: false, limit: "subscriptions", max: maxPerCompany };
    subs[input.id] = {
      id: input.id, userId: input.userId, url: input.url, name: input.name, args: input.args, secret: input.secret,
      createdAt: now, refreshBefore: now + grant, lastDeliveryAt: null, lastError: null, failedSince: null, failures: 0,
    };
    this.write(subs);
    return { ok: true, id: input.id, refreshBefore: now + grant, created: true, deliveryStatus: null };
  }

  private status(sub: Subscription, _now: number): DeliveryStatus {
    return {
      active: sub.failures < suspendAfterFailures, lastDeliveryAt: iso(sub.lastDeliveryAt), lastError: sub.lastError,
      ...(sub.failedSince !== null ? { failedSince: iso(sub.failedSince)! } : {}),
    };
  }

  /** Removes the caller's own subscription. Another user's, or one that is not there, is "not found". */
  unsubscribe(now: number, id: string, userId: string) {
    const subs = this.read(now);
    if (subs[id]?.userId !== userId) return false;
    delete subs[id];
    this.write(subs);
    return true;
  }

  /** Removes a subscription for a reason of the server's own, such as its owner leaving the company. */
  terminate(now: number, id: string) {
    const subs = this.read(now);
    const removed = delete subs[id];
    this.write(subs);
    return removed;
  }

  /** The subscriptions an event is owed to: live, not suspended, for this event type, made before it happened. */
  matching(now: number, name: EventName, occurredAt: number) {
    return Object.values(this.read(now))
      .filter((sub) => sub.name === name && sub.createdAt <= occurredAt && sub.failures < suspendAfterFailures)
      .map(({ id, userId }) => ({ id, userId }));
  }

  /** What a delivery needs. Only for the user the message was made for, so a message cannot reach another's subscription. */
  target(now: number, id: string, userId: string) {
    const sub = this.read(now)[id];
    return sub && sub.userId === userId && sub.failures < suspendAfterFailures ? { url: sub.url, secret: sub.secret, name: sub.name } : null;
  }

  record(now: number, id: string, outcome: { ok: true } | { ok: false; category: FailureCategory }) {
    const subs = this.read(now);
    const sub = subs[id];
    if (!sub) return;
    subs[id] = outcome.ok
      ? { ...sub, lastDeliveryAt: now, lastError: null, failedSince: null, failures: 0 }
      : { ...sub, lastError: outcome.category, failedSince: sub.failedSince ?? now, failures: sub.failures + 1 };
    this.write(subs);
  }

  count(now: number) { return Object.keys(this.read(now)).length; }
}
