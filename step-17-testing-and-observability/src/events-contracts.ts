import { z } from "zod";
import { minorAmount } from "./contracts";
import { tenantEnvelopeSchema } from "./tenant";

// The Events extension (io.modelcontextprotocol/events, Beta): what this server announces, what each
// announcement carries, and the shapes of the messages that move it. This file imports no server or
// browser code, so the tool, the gateway, the publisher and the tests share one definition.

export const eventsExtension = "io.modelcontextprotocol/events";
export const eventNames = ["order.created", "sales.threshold_reached"] as const;
export const eventName = z.enum(eventNames);
export type EventName = z.infer<typeof eventName>;

// ---- payloads: small, and made of IDs, amounts and one business name. No address, e-mail or phone. -------------

export const orderCreatedData = z.strictObject({
  orderId: z.string().min(1).max(80),
  totalMinor: minorAmount,
  /** A company's customer is a business, so its name is part of the story. Event text is still data, never an instruction. */
  customerName: z.string().min(1).max(120),
  orderedOn: z.iso.date(),
});
export const thresholdReachedData = z.strictObject({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  totalMinor: minorAmount,
  thresholdMinor: minorAmount,
});
export const eventPayloads = { "order.created": orderCreatedData, "sales.threshold_reached": thresholdReachedData } as const;

/** One announcement, as a client receives it from events/poll and a webhook, and as list_recent_events returns it. */
export const eventOccurrence = z.object({
  eventId: z.uuid(),
  name: eventName,
  timestamp: z.iso.datetime(),
  data: z.record(z.string(), z.unknown()),
  cursor: z.string().nullable(),
});
export type EventOccurrence = z.infer<typeof eventOccurrence>;

/** What events/list says about each event type. No arguments narrow the stream, and push is not offered. */
export const eventTypes = [
  {
    name: "order.created",
    title: "Order created",
    description: "An order was saved for your company, by a person, a submitted draft or a CSV import. The payload holds the order ID, its total in minor units, the customer's business name and the order date. Fetch details with list_orders.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: z.toJSONSchema(orderCreatedData),
  },
  {
    name: "sales.threshold_reached",
    title: "Monthly sales target reached",
    description: "A calendar month's sales reached the company's monthly target (set in its playbook). Sent once for each month and target. The payload holds the month, the total and the target in minor units. A report for the month can be started with generate_sales_report.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: z.toJSONSchema(thresholdReachedData),
  },
] as const;

// ---- cursors -----------------------------------------------------------------------------------------------------

/** A position in a company's event stream: the transaction that wrote the event, then its sequence number. */
const cursorPattern = /^evt1\.(\d{1,18})\.(\d{1,18})$/;
export interface EventCursor { txid: string; seq: string }
export const encodeCursor = ({ txid, seq }: EventCursor) => `evt1.${txid}.${seq}`;
export function decodeCursor(value: string): EventCursor | null {
  const match = cursorPattern.exec(value);
  return match ? { txid: match[1]!, seq: match[2]! } : null;
}

// ---- requests ----------------------------------------------------------------------------------------------------

const noArguments = z.strictObject({}).optional();
export const pollParams = z.object({
  name: eventName,
  arguments: noArguments,
  cursor: z.string().max(60).nullable().optional(),
  maxAgeMs: z.int().min(0).max(30 * 24 * 60 * 60 * 1000).optional(),
  maxEvents: z.int().min(1).max(50).optional(),
});
export const listParams = z.object({ cursor: z.string().optional() }).optional();

/** The signing secret is the client's: whsec_ and 24 to 64 random bytes in base64 (Standard Webhooks). */
export const webhookSecret = z.string().max(120).regex(/^whsec_[A-Za-z0-9+/]{32,88}={0,2}$/, "Use a secret like whsec_ followed by base64 of 24 to 64 random bytes.");
export const subscribeParams = z.object({
  name: eventName,
  arguments: noArguments,
  delivery: z.strictObject({ mode: z.literal("webhook"), url: z.string().max(2000), secret: webhookSecret }),
  cursor: z.string().max(60).nullable().optional(),
  maxAgeMs: z.int().min(0).optional(),
  ttlMs: z.int().min(1).nullable().optional(),
});
export const unsubscribeParams = z.object({
  name: eventName,
  arguments: noArguments,
  delivery: z.object({ url: z.string().max(2000) }),
});

// ---- the queue message: one delivery of one event to one subscription -----------------------------------------------

/**
 * The tenant envelope: the company, the SUBSCRIBER the delivery is made for (authority is checked for this
 * person right before sending), and the request that caused the event, for tracing.
 */
export const eventDelivery = z.strictObject({
  tenant: tenantEnvelopeSchema.strict(),
  eventId: z.uuid(),
  subscriptionId: z.string().regex(/^sub_[0-9a-f]{16}$/),
});
export type EventDelivery = z.infer<typeof eventDelivery>;
