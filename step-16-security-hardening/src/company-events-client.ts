import { tenantObjectName, type TenantContext } from "./tenant";
import type { EventName } from "./events-contracts";
import type { FailureCategory, SubscribeOutcome } from "./company-events-core";

/** What the gateway, the publisher and the delivery consumer see of a company's subscription object. */
export interface CompanyEventsClient {
  isVerified(userId: string, url: string): Promise<boolean>;
  markVerified(userId: string, url: string): Promise<void>;
  subscribe(input: { id: string; userId: string; url: string; name: EventName; args: string; secret: string; ttlMs: number | null | undefined }): Promise<SubscribeOutcome>;
  unsubscribe(id: string, userId: string): Promise<boolean>;
  terminate(id: string): Promise<boolean>;
  matching(name: EventName, occurredAt: number): Promise<Array<{ id: string; userId: string }>>;
  target(id: string, userId: string): Promise<{ url: string; secret: string; name: EventName } | null>;
  record(id: string, outcome: { ok: true } | { ok: false; category: FailureCategory }): Promise<void>;
}

/** The part of a Durable Object namespace this module uses, so tests can pass a plain object. */
export interface CompanyEventsNamespace { getByName(name: string): CompanyEventsClient }

/**
 * The company's object. Its name, org:<orgId>, comes from the verified company, never from tool input, so a
 * caller cannot name another company's object, and two companies never share one.
 */
export function companyEventsFor(namespace: CompanyEventsNamespace, ctx: Pick<TenantContext, "orgId" | "userId">): CompanyEventsClient {
  return namespace.getByName(tenantObjectName(ctx, "company"));
}
