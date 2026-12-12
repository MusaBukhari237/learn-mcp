import { describe, expect, it } from "vitest";
import * as server from "../../src/contracts";
import * as widget from "../src/contracts";
import { monthSales, orderForm, ordersResult } from "../src/demo";

describe("one schema for the server and the widgets", () => {
  it("is literally the same object on both sides", () => {
    expect(widget.listOrdersResult).toBe(server.listOrdersResult);
    expect(widget.salesSummaryResult).toBe(server.salesSummaryResult);
    expect(widget.orderFormData).toBe(server.orderFormData);
    expect(widget.createOrderInput).toBe(server.createOrderInput);
    expect(widget.createOrderResult).toBe(server.createOrderResult);
  });

  it("accepts the sample results the gallery draws, which have the server's shape", () => {
    expect(widget.listOrdersResult.safeParse(ordersResult).success).toBe(true);
    expect(widget.salesSummaryResult.safeParse(monthSales).success).toBe(true);
    expect(widget.orderFormData.safeParse(orderForm).success).toBe(true);
  });

  it("rejects an amount that is not whole minor units, and a receipt without an order ID", () => {
    expect(widget.listOrdersResult.safeParse({ ...ordersResult, orders: [{ ...ordersResult.orders[0], totalCents: "8.25" }] }).success).toBe(false);
    expect(widget.listOrdersResult.safeParse({ ...ordersResult, orders: [{ ...ordersResult.orders[0], totalCents: "-5" }] }).success).toBe(false);
    expect(widget.createOrderResult.safeParse({ lines: 1, totalCents: "100" }).success).toBe(false);
    expect(widget.createOrderResult.safeParse({ success: true }).success).toBe(false);
    expect(widget.createOrderResult.safeParse({ orderId: "not-a-uuid", lines: 1, totalCents: "100" }).success).toBe(false);
  });

  it("never lets a company, a user or a tool name into what the widget sends", () => {
    const base = { customerId: "c1", orderedOn: "2026-09-30", items: [{ productId: "p1", quantity: 2 }] };
    expect(widget.createOrderInput.safeParse(base).success).toBe(true);
    expect(widget.createOrderInput.safeParse({ ...base, orgId: "other" }).success).toBe(false);
    expect(widget.createOrderInput.safeParse({ ...base, userId: "other" }).success).toBe(false);
    expect(widget.listOrdersInput.safeParse({ orgId: "other" }).success).toBe(false);
  });
});

describe("a dashboard is checked one panel at a time", () => {
  const kpi = { type: "kpi", props: { label: "Orders", value: "380", delta: 8, sparkline: [1, 2] } };

  it("keeps the valid panels and counts the ones it left out", () => {
    const { parts, omitted } = widget.parseParts([
      kpi,
      { type: "kpi", props: { label: "Broken", value: 3, delta: "x" } },
      { type: "script", props: {} },
      "nonsense",
      { type: "abstain", props: { title: "Why", reason: "Not enough days." } },
    ]);
    expect(parts.map((part) => part.type)).toEqual(["kpi", "abstain"]);
    expect(omitted).toBe(3);
  });

  it("reads nothing from a result that is not a list, and caps the panels at twelve", () => {
    expect(widget.parseParts({ type: "kpi" })).toEqual({ parts: [], omitted: 0 });
    const many = Array.from({ length: 20 }, () => kpi);
    const { parts, omitted } = widget.parseParts(many);
    expect(parts).toHaveLength(12);
    expect(omitted).toBe(8);
  });
});
