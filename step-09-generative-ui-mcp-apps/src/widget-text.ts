import type { ListOrdersResult, OrderFormData, SalesSummaryResult } from "./contracts";

// The words behind each screen. A client that cannot show a widget still gets a readable answer in
// the tool result's text, and the model reads the same text when it explains the screen to the user.

/** A minor-unit amount as money in this currency: 825 cents is "$8.25", 825 yen is "¥825". */
export function formatMinor(minor: string | number, currency: string) {
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(Number(minor) / 10 ** digits);
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function ordersText({ orders, totalMatching, nextCursor, currency, filters }: ListOrdersResult) {
  if (orders.length === 0) return totalMatching === 0 ? "No orders match." : "No more orders.";
  const lines = orders.map((order) =>
    `- ${order.orderedOn} · ${order.customerName} (${order.customerId}) · ${formatMinor(order.totalCents, currency)} · order ${order.orderId}`);
  const more = nextCursor
    ? `More orders are available: call list_orders again with cursor "${nextCursor}"${Object.keys(filters).length ? " and the same filters" : ""}.`
    : "That is every matching order.";
  return [`${orders.length} of ${plural(totalMatching, "matching order")} shown, newest first:`, ...lines, more].join("\n");
}

const breakdownNames = { month: "month", customer: "customer", product: "product" } as const;

export function salesText({ by, rows, currency, capped }: SalesSummaryResult) {
  if (rows.length === 0) return "No sales in this period.";
  const total = rows.reduce((sum, row) => sum + Number(row.value), 0);
  const lines = rows.map((row) => `- ${row.label}: ${formatMinor(row.value, currency)}`);
  const note = capped ? ["Only the 20 largest groups are shown. Narrow the date range to see others."] : [];
  return [
    `Revenue by ${breakdownNames[by]}, largest first (${currency}). The ${plural(rows.length, "group")} below total ${formatMinor(total, currency)}:`,
    ...lines, ...note,
  ].join("\n");
}

export function formText({ today, currency, customers, products, moreCustomers, moreProducts }: OrderFormData) {
  return [
    `The order form is open. It offers ${plural(customers.length, "customer")} and ${plural(products.length, "product")} (prices in ${currency}), dated ${today} by default.`,
    "To record an order without the form, call create_order with customerId, orderedOn and items [{productId, quantity}].",
    "Customers:", ...customers.map((customer) => `- ${customer.id}: ${customer.name}`),
    ...(moreCustomers ? ["(There are more customers than the form lists.)"] : []),
    "Products:", ...products.map((product) => `- ${product.id}: ${product.name} (${formatMinor(product.unitCents, currency)})`),
    ...(moreProducts ? ["(There are more products than the form lists.)"] : []),
  ].join("\n");
}
