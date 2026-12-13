import { quote } from "./untrusted";
import type { ListOrdersResult, OrderFormData, ReportStatusResult, SalesSummaryResult } from "./contracts";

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
    `- ${order.orderedOn} · ${quote(order.customerName)} (${order.customerId}) · ${formatMinor(order.totalCents, currency)} · order ${order.orderId}`);
  const more = nextCursor
    ? `More orders are available: call list_orders again with cursor "${nextCursor}"${Object.keys(filters).length ? " and the same filters" : ""}.`
    : "That is every matching order.";
  return [`${orders.length} of ${plural(totalMatching, "matching order")} shown, newest first:`, ...lines, more].join("\n");
}

const breakdownNames = { month: "month", customer: "customer", product: "product" } as const;

export function salesText({ by, rows, currency, capped }: SalesSummaryResult) {
  if (rows.length === 0) return "No sales in this period.";
  const total = rows.reduce((sum, row) => sum + Number(row.value), 0);
  const lines = rows.map((row) => `- ${quote(row.label)}: ${formatMinor(row.value, currency)}`);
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
    "Customers:", ...customers.map((customer) => `- ${customer.id}: ${quote(customer.name)}`),
    ...(moreCustomers ? ["(There are more customers than the form lists.)"] : []),
    "Products:", ...products.map((product) => `- ${product.id}: ${quote(product.name)} (${formatMinor(product.unitCents, currency)})`),
    ...(moreProducts ? ["(There are more products than the form lists.)"] : []),
  ].join("\n");
}

// ---- sales reports -------------------------------------------------------------------------------

/** What a report is doing, in words. Used by the tool result, and by the task's status message and result. */
export function reportStateText({ phase, approvalRecorded, error }: Pick<ReportStatusResult, "phase" | "approvalRecorded" | "error">) {
  const reason = error ? ` ${error}` : "";
  switch (phase) {
    case "queued": return "The report is queued.";
    case "awaiting_confirmation": return "The report is waiting for the person who asked for it to confirm that it covers more than a year.";
    case "reading_orders": return "Step 3 of 6: reading the orders.";
    case "calculating_totals": return "Step 4 of 6: calculating the totals.";
    case "awaiting_approval": return approvalRecorded
      ? "Approved. The report is being published."
      : "Step 5 of 6: the report is ready and waits for a company owner or admin to approve it.";
    case "published": return "The report is published.";
    case "refused": return `The report was stopped.${reason}`;
    case "expired": return `The report expired.${reason}`;
    case "failed": return `The report failed.${reason}`;
    case "cancelled": return `The report was cancelled.${reason}`;
  }
}

export function reportText(report: ReportStatusResult) {
  const period = report.from === report.to ? report.from : `${report.from} to ${report.to}`;
  const lines = [`Sales report for ${period} (${report.runId}). ${reportStateText(report)}`];
  const { summary, currency } = report;
  if (summary) {
    lines.push(`${plural(summary.orderCount, "order")} totalling ${formatMinor(summary.totalMinor, currency)}.`);
    lines.push("By month:", ...summary.monthly.map((row) => `- ${row.key}: ${formatMinor(row.totalMinor, currency)}`));
    lines.push("Top products:", ...summary.topProducts.map((row) => `- ${row.key}: ${formatMinor(row.totalMinor, currency)}`));
    lines.push("Top customers:", ...summary.topCustomers.map((row) => `- ${row.key}: ${formatMinor(row.totalMinor, currency)}`));
  }
  return lines.join("\n");
}
