import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { getSettings, type SettingsCache } from "./company-settings";
import {
  createOrderInput, createOrderResult, listOrdersInput, listOrdersResult, openOrderFormInput, orderFormData,
  salesSummaryResult, summaryInput, widgetUris,
} from "./contracts";
import type { CompanySql } from "./db";
import { createOrder, formChoices, listOrders, salesSummary, UnavailableOrderReference } from "./order-data";
import { rowLimit } from "./sales";
import { toEnvelope, type TenantContext } from "./tenant";
import type { Announce } from "./announce";
import { read, recover, toolError, toolResult, widgetResult } from "./tool-result";
import { formText, ordersText, salesText } from "./widget-text";

// Three tools show a screen (list_orders, get_sales_summary, open_order_form) and one writes
// (create_order). A client without MCP Apps ignores _meta.ui and reads the text in the result.
// The company comes from the tenant context, never from a tool argument, and the widget reaches
// these tools only through the host, as the signed-in user, so each call is checked like any other.

export function registerOrderTools(server: McpServer, ctx: TenantContext, withCompany: CompanySql, cache: SettingsCache, announce: Announce) {
  const currencyOf = async () => (await getSettings(ctx, withCompany, cache)).settings.currency;

  registerAppTool(server, "list_orders", {
    title: "Orders table",
    description: "Show your connected company's orders as a sortable table in the chat, newest first, with how many match in all. Use it when the user asks to see, list or look up orders. Filter by date, customer ID or product ID; pass nextCursor with the same filters for another page. For a chart of revenue use get_sales_summary instead.",
    inputSchema: listOrdersInput,
    outputSchema: listOrdersResult,
    annotations: read,
    _meta: { ui: { resourceUri: widgetUris.orders } },
  }, (input) => recover(async () => {
    const currency = await currencyOf();
    const page = await withCompany((sql, orgId) => listOrders(sql, orgId, input));
    const data = { ...page, currency };
    return widgetResult(data, `${page.orders.length} of ${page.totalMatching} matching orders.`, ordersText(data), { untrusted: ["orders[].customerName"] });
  }, "Could not list orders. Try again with the same filters."));

  registerAppTool(server, "get_sales_summary", {
    title: "Sales chart",
    description: `Show your company's revenue as a chart in the chat, by month (a trend), by customer or by product (a ranking). Use it when the user asks how sales are doing, wants a trend or a top list. Supply a date range to narrow it. Amounts are in the currency's minor unit, and at most ${rowLimit} groups come back. To read individual orders use list_orders.`,
    inputSchema: summaryInput,
    outputSchema: salesSummaryResult,
    annotations: read,
    _meta: { ui: { resourceUri: widgetUris.sales } },
  }, (input) => recover(async () => {
    const currency = await currencyOf();
    const { rows } = await withCompany((sql, orgId) => salesSummary(sql, orgId, input));
    const data = { by: input.by, currencyUnit: "cents" as const, currency, rows, capped: rows.length >= rowLimit };
    return widgetResult(data, `${rows.length} revenue groups.`, salesText(data), { untrusted: ["rows[].label"] });
  }, "Could not summarize sales. Try again."));

  registerAppTool(server, "open_order_form", {
    title: "Order form",
    description: "Open an order-entry form in the chat, filled with your company's customers and products and the current prices. Use it when the user wants to place or enter an order and has not given every detail. The user fills it in and submits it, and the form calls create_order itself. If the user has already given the customer, products and quantities, call create_order directly instead.",
    inputSchema: openOrderFormInput,
    outputSchema: orderFormData,
    annotations: read,
    _meta: { ui: { resourceUri: widgetUris.orderEntry } },
  }, () => recover(async () => {
    const currency = await currencyOf();
    const choices = await withCompany((sql, orgId) => formChoices(sql, orgId));
    // The date comes from the server's clock, so the form never depends on the browser's.
    const data = { today: new Date().toISOString().slice(0, 10), currency, ...choices };
    return widgetResult(data, `Order form ready: ${data.customers.length} customers, ${data.products.length} products.`, formText(data), { untrusted: ["customers[].name", "products[].name"] });
  }, "Could not open the order form. Try again."));

  server.registerTool("create_order", {
    description: "Record a confirmed order for the connected company using a customer ID, date and quantities. The current catalog prices are copied to the order. A retry can create another order, so check recent orders before retrying after an error. The order form calls this tool when the user submits it.",
    inputSchema: createOrderInput,
    outputSchema: createOrderResult,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
  }, (input) => recover(async () => {
    try {
      const data = await withCompany((sql, orgId) => createOrder(sql, orgId, input, toEnvelope(ctx)));
      await announce();
      return toolResult(data, `Recorded order ${data.orderId}.`);
    } catch (error) {
      if (error instanceof UnavailableOrderReference) return toolError("A customer or product is unavailable. Check the IDs and try again.");
      throw error;
    }
  }, "Could not confirm the order. Check recent orders before retrying."));
}
