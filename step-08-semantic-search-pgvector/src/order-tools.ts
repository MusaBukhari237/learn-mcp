import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CompanySql } from "./db";
import {
  createOrder, listOrders, listOrdersInput, orderInput, orderRow, salesSummary, summaryInput, UnavailableOrderReference,
} from "./order-data";
import { metrics } from "./sales";
import { read, recover, toolError, toolResult } from "./tool-result";

export function registerOrderTools(server: McpServer, withCompany: CompanySql) {
  server.registerTool("list_orders", {
    description: "List your connected company's orders newest first. Filter by date, customer ID or product ID. Pass nextCursor with the same filters for another page.",
    inputSchema: listOrdersInput,
    outputSchema: z.object({ orders: z.array(orderRow), nextCursor: z.string().nullable() }),
    annotations: read,
  }, (input) => recover(async () => {
    const page = await withCompany((sql, orgId) => listOrders(sql, orgId, input));
    return toolResult(page, `${page.orders.length} orders on this page.`);
  }, "Could not list orders. Try again with the same filters."));

  server.registerTool("get_sales_summary", {
    description: "Summarize revenue in cents for your company by month, product or customer. Supply a date range to narrow the result.",
    inputSchema: summaryInput,
    outputSchema: z.object({ by: z.enum(["month", "customer", "product"]), currencyUnit: z.literal("cents"), rows: metrics }),
    annotations: read,
  }, (input) => recover(async () => {
    const { rows } = await withCompany((sql, orgId) => salesSummary(sql, orgId, input));
    return toolResult({ by: input.by, currencyUnit: "cents" as const, rows }, `${rows.length} revenue groups.`);
  }, "Could not summarize sales. Try again."));

  server.registerTool("create_order", {
    description: "Record a confirmed order for the connected company using a customer ID, date and quantities. The current catalog prices are copied to the order. A retry can create another order.",
    inputSchema: orderInput,
    outputSchema: z.object({ orderId: z.uuid(), lines: z.number(), totalCents: z.string() }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
  }, (input) => recover(async () => {
    try {
      const data = await withCompany((sql, orgId) => createOrder(sql, orgId, input));
      return toolResult(data, `Recorded order ${data.orderId}.`);
    } catch (error) {
      if (error instanceof UnavailableOrderReference) return toolError("A customer or product is unavailable. Check the IDs and try again.");
      throw error;
    }
  }, "Could not confirm the order. Check recent orders before retrying."));
}
