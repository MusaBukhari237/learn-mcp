import { z } from "zod";

// The data contracts between the server and its widgets. This file has no server or browser
// imports on purpose: the Worker imports it to validate what a tool takes and returns, and the
// widgets import the very same schemas to validate what arrives in structuredContent and what
// a server receipt must look like before the screen says "done". One definition, so the tool,
// the widget and the TypeScript types cannot drift apart.

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const isoDay = z.iso.date();

/** A three-letter ISO 4217 code, from the company's settings. */
export const currencyCode = z.string().regex(/^[A-Z]{3}$/);

/**
 * An amount in the currency's minor unit (cents for USD, yen for JPY, fils for KWD) as a decimal
 * string, because a total can outgrow what a JSON number holds exactly. Fifteen digits keep it a
 * safe integer for the widget, which converts it once, at the edge.
 */
export const minorAmount = z.string().regex(/^\d{1,15}$/, "An amount is whole minor units, up to 15 digits.");

// ---- list_orders -----------------------------------------------------------------------------

const cursorSchema = z.string().max(91).refine((value) => {
  const [date, orderId, extra] = value.split("~");
  return extra === undefined && isoDay.safeParse(date).success && id.safeParse(orderId).success;
}, "Use the nextCursor from list_orders.");

const range = { from: isoDay.optional(), through: isoDay.optional() };
export function validRange({ from, through }: { from?: string | undefined; through?: string | undefined }) {
  return !from || !through || from <= through;
}

export const listOrdersInput = z.strictObject({
  ...range,
  customerId: id.optional(),
  productId: id.optional(),
  limit: z.number().int().min(1).max(30).default(10),
  cursor: cursorSchema.optional(),
}).refine(validRange, "From must be on or before through.");
export type ListOrdersInput = z.infer<typeof listOrdersInput>;

export const orderRow = z.object({
  orderId: z.string().min(1).max(80),
  orderedOn: isoDay,
  customerId: z.string().min(1).max(80),
  customerName: z.string().min(1).max(120),
  totalCents: minorAmount,
});
export type OrderRow = z.infer<typeof orderRow>;

/** The filters a page was read with, echoed so a widget can ask for the next page of the same list. */
export const orderFilters = z.object({
  from: isoDay.optional(),
  through: isoDay.optional(),
  customerId: id.optional(),
  productId: id.optional(),
});
export type OrderFilters = z.infer<typeof orderFilters>;

export const listOrdersResult = z.object({
  orders: z.array(orderRow).max(30),
  nextCursor: z.string().nullable(),
  /** How many orders match the filters in all, so "12 loaded of 37 matching" is exact. */
  totalMatching: z.number().int().min(0),
  currency: currencyCode,
  filters: orderFilters,
});
export type ListOrdersResult = z.infer<typeof listOrdersResult>;

// ---- get_sales_summary -----------------------------------------------------------------------

export const salesBreakdowns = ["month", "customer", "product"] as const;

export const summaryInput = z.strictObject({
  ...range, by: z.enum(salesBreakdowns),
}).refine(validRange, "From must be on or before through.");

export const summaryRow = z.object({ label: z.string().min(1).max(200), value: minorAmount });

export const salesSummaryResult = z.object({
  by: z.enum(salesBreakdowns),
  currencyUnit: z.literal("cents"),
  currency: currencyCode,
  rows: z.array(summaryRow).max(20),
  /** True when the result hit the twenty-row cap, so a chart must say it shows only the largest. */
  capped: z.boolean(),
});
export type SalesSummaryResult = z.infer<typeof salesSummaryResult>;

// ---- create_order ----------------------------------------------------------------------------

export const orderLine = z.strictObject({ productId: id, quantity: z.number().int().min(1).max(10_000) });

export const createOrderInput = z.strictObject({
  customerId: id,
  orderedOn: isoDay,
  items: z.array(orderLine)
    .min(1).max(25)
    .refine((items) => new Set(items.map(({ productId }) => productId)).size === items.length, "Combine duplicate products into one line."),
});
export type CreateOrderInput = z.infer<typeof createOrderInput>;

/** What the server returns once an order is stored. A widget shows success only when it can read this. */
export const createOrderResult = z.object({
  orderId: z.uuid(),
  lines: z.number().int().min(1),
  totalCents: minorAmount,
});
export type CreateOrderResult = z.infer<typeof createOrderResult>;

// ---- open_order_form -------------------------------------------------------------------------

export const openOrderFormInput = z.strictObject({});

export const formCustomer = z.object({ id: z.string().min(1).max(80), name: z.string().min(1).max(120) });
export const formProduct = z.object({ id: z.string().min(1).max(80), name: z.string().min(1).max(120), unitCents: minorAmount });

/** The most customers or products the form offers; a company with more is told to ask for one by ID. */
export const formChoiceLimit = 100;

export const orderFormData = z.object({
  /** The server's UTC date, so the form never trusts the browser's clock for the order date. */
  today: isoDay,
  currency: currencyCode,
  customers: z.array(formCustomer).max(formChoiceLimit),
  products: z.array(formProduct).max(formChoiceLimit),
  moreCustomers: z.boolean(),
  moreProducts: z.boolean(),
});
export type OrderFormData = z.infer<typeof orderFormData>;

// ---- the widgets and the tools that feed them --------------------------------------------------

/** The `ui://` address of each widget. A tool points at one with _meta.ui.resourceUri. */
export const widgetUris = {
  orders: "ui://stockroom/orders.html",
  sales: "ui://stockroom/sales.html",
  orderEntry: "ui://stockroom/order-entry.html",
} as const;

/** The server tools a widget may call back through the host. Fixed in code, never taken from a result. */
export const widgetTools = { listOrders: "list_orders", createOrder: "create_order" } as const;
