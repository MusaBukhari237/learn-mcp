import type { CompanyEventsClient } from "./company-events-client";
import type { CompanySql } from "./db";
import type { EventDelivery } from "./events-contracts";
import { loadEvent, publishOutbox } from "./events-data";
import { checkCallbackUrl, messageId, postSigned } from "./events-webhook";

// Webhook delivery, in two halves. The publisher turns the outbox's unpublished events into one queue message
// for each (event, subscription), so a slow client slows only its own message. The consumer sends one signed
// POST for one message, after checking again that the subscriber may still have it.

export interface EventQueue {
  sendBatch(batch: Array<{ body: EventDelivery }>): Promise<unknown>;
}

const queueBatch = 100;

/**
 * Publishes what the outbox holds for this company. Safe to call at any time and from anywhere: after an order
 * is saved, from a schedule, from a test. An event nobody subscribes to is marked published with no message.
 */
export async function publishEvents(withCompany: CompanySql, subscriptions: CompanyEventsClient, queue: EventQueue) {
  return publishOutbox(withCompany, async (events, orgId) => {
    const messages: Array<{ body: EventDelivery }> = [];
    for (const event of events) {
      for (const sub of await subscriptions.matching(event.name, Date.parse(event.occurredAt))) {
        messages.push({ body: {
          // The company, the subscriber the delivery is for, and the request that caused the event.
          tenant: { orgId, userId: sub.userId, requestId: event.requestId }, eventId: event.eventId, subscriptionId: sub.id,
        } });
      }
    }
    for (let from = 0; from < messages.length; from += queueBatch) await queue.sendBatch(messages.slice(from, from + queueBatch));
  });
}

export interface DeliveryDeps {
  withCompany: CompanySql;
  subscriptions: CompanyEventsClient;
  /** Is this user a member of the company right now? Read from the auth database on every delivery. */
  isMember(userId: string): Promise<boolean>;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
}

/** "delivered" and "dropped" end the message. "retry" asks the queue to try again later. */
export type DeliveryOutcome = "delivered" | "dropped" | "retry";

export async function deliverEvent(deps: DeliveryDeps, message: EventDelivery): Promise<DeliveryOutcome> {
  const { subscriptions } = deps;
  const { userId } = message.tenant;
  // Delivering an event is an action for the subscriber. If they have left, their subscriptions go with them.
  if (!await deps.isMember(userId)) {
    await subscriptions.terminate(message.subscriptionId);
    return "dropped";
  }
  const target = await subscriptions.target(message.subscriptionId, userId);
  if (!target) return "dropped"; // expired, suspended, replaced, or never this user's
  let url: URL;
  try { url = checkCallbackUrl(target.url); } catch {
    await subscriptions.terminate(message.subscriptionId);
    return "dropped";
  }
  const event = await loadEvent(deps.withCompany, message.eventId);
  if (!event || event.name !== target.name) return "dropped";

  // The cursor in a delivery is the position after this event. A receiver that falls behind catches up by polling from it.
  const body = JSON.stringify(event);
  const result = await postSigned(deps.fetch, {
    url: url.href, secret: target.secret, subscriptionId: message.subscriptionId, body, now: deps.now?.() ?? Date.now(),
    messageId: await messageId(message.subscriptionId, event.eventId),
  });
  if (result.ok) {
    await subscriptions.record(message.subscriptionId, { ok: true });
    return "delivered";
  }
  await subscriptions.record(message.subscriptionId, { ok: false, category: result.category });
  return "retry";
}
