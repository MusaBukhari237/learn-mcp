import { DurableObject } from "cloudflare:workers";
import { CompanyEventsCore, type FailureCategory, type SubscribeOutcome } from "./company-events-core";
import type { EventName } from "./events-contracts";

/**
 * One company's webhook subscriptions. Named org:<orgId>, so every call for the company reaches this same
 * object, one at a time. State is in the object's SQLite-backed storage, never in a class field.
 */
export class CompanyEvents extends DurableObject<Env> {
  private readonly core = new CompanyEventsCore(this.ctx.storage.kv);

  isVerified(userId: string, url: string) { return this.core.isVerified(userId, url, Date.now()); }
  markVerified(userId: string, url: string) { this.core.markVerified(userId, url, Date.now()); }
  subscribe(input: { id: string; userId: string; url: string; name: EventName; args: string; secret: string; ttlMs: number | null | undefined }): SubscribeOutcome {
    return this.core.subscribe(Date.now(), input);
  }
  unsubscribe(id: string, userId: string) { return this.core.unsubscribe(Date.now(), id, userId); }
  terminate(id: string) { return this.core.terminate(Date.now(), id); }
  matching(name: EventName, occurredAt: number) { return this.core.matching(Date.now(), name, occurredAt); }
  target(id: string, userId: string) { return this.core.target(Date.now(), id, userId); }
  record(id: string, outcome: { ok: true } | { ok: false; category: FailureCategory }) { this.core.record(Date.now(), id, outcome); }
}
