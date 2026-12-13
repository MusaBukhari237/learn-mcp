import { queueSuffix } from "./resource-names";
import { exports } from "cloudflare:workers";
import { backgroundRoute } from "./background-route";
import { companyEventsFor } from "./company-events-client";
import { eventDelivery } from "./events-contracts";
import { deliverEvent, publishEvents } from "./events-delivery";
import { eventDlqName, eventQueueName } from "./resource-names";
import { getPrincipal, tenantKey } from "./tenant";
import { tenantDb } from "./tenant-router";

type Route = NonNullable<Awaited<ReturnType<typeof backgroundRoute>>>;

/** Publishes one company's outbox. Used after an import saves orders, and by the schedule. Never throws: the outbox keeps what it could not send. */
export async function publishCompanyEvents(env: Env, route: Route) {
  try {
    const subscriptions = companyEventsFor(exports.CompanyEvents, { orgId: route.orgId, userId: "event-publisher" });
    return await publishEvents(tenantDb(env, route), subscriptions, env.EVENT_DELIVERIES);
  } catch {
    console.warn(tenantKey(route, "events", "publish"), "Events are waiting in the outbox for the next attempt.");
    return 0;
  }
}

/**
 * The schedule: finds events that were saved but not published (a failed send after a commit, a Worker that stopped
 * between the two) and publishes them. It runs with no person behind it, as the event publisher: it reads unpublished
 * events and marks them published, and its database role can do nothing else to them.
 */
export async function sweepOutbox(env: Env) {
  const { results } = await env.AUTH_DB.prepare('SELECT id FROM "organization" ORDER BY id LIMIT 500').all<{ id: string }>();
  let published = 0;
  for (const { id } of results) {
    const route = await backgroundRoute(env.AUTH_DB, id).catch(() => null);
    if (route) published += await publishCompanyEvents(env, route);
  }
  return published;
}

/** How long to wait before the next try: 10 seconds, then doubling, up to 15 minutes. */
export const retryDelaySeconds = (attempts: number) => Math.min(900, 10 * 2 ** Math.max(0, attempts - 1));

export async function consumeEventDeliveries(batch: MessageBatch<unknown>, env: Env) {
  if (batch.queue !== eventQueueName + queueSuffix(env) && batch.queue !== eventDlqName + queueSuffix(env)) throw new Error("Unrecognized event queue.");
  for (const message of batch.messages) {
    const parsed = eventDelivery.safeParse(message.body);
    if (!parsed.success) {
      console.warn("Discarded an invalid event delivery message.");
      message.ack();
      continue;
    }
    const { tenant, subscriptionId } = parsed.data;
    if (batch.queue === eventDlqName + queueSuffix(env)) {
      // Retries are used up. The subscription already shows the failures, and the client can catch up by polling.
      console.warn(tenantKey(tenant, "events", subscriptionId), "Event delivery was abandoned after repeated failures.");
      message.ack();
      continue;
    }
    try {
      const route = await backgroundRoute(env.AUTH_DB, tenant.orgId);
      if (!route) { message.ack(); continue; }
      const outcome = await deliverEvent({
        withCompany: tenantDb(env, route),
        subscriptions: companyEventsFor(exports.CompanyEvents, tenant),
        // The subscriber's membership is read from the auth database right before sending.
        isMember: async (userId) => (await getPrincipal(env.AUTH_DB, userId, tenant.orgId)) !== null,
        fetch: (input, init) => fetch(input, init),
      }, parsed.data);
      if (outcome === "retry") message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
      else message.ack();
    } catch {
      console.warn(tenantKey(tenant, "events", subscriptionId), "Event delivery will retry.");
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    }
  }
}
