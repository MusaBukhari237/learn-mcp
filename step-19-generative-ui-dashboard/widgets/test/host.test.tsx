import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { orderFormData, listOrdersResult, salesSummaryResult } from "../src/contracts";
import { monthSales, orderForm, ordersResult } from "../src/demo";
import { OrderEntryForm } from "../src/forms";
import { money, setLocale } from "../src/format";
import { mount } from "../src/host";
import { SalesChart } from "../src/metrics";
import { OrdersTable } from "../src/tables";

// A real MCP Apps host (AppBridge) on one end of an in-memory pair, and the widget's own mount() on
// the other: the same protocol the chat uses, without the iframe.

const receipt = { orderId: "4f2c9a10-1b7e-4e0a-9d6f-0123456789ab", lines: 1, totalCents: "4900" };
let container: HTMLElement;

async function host<P extends object>(
  name: string, Component: Parameters<typeof mount<P>>[1], schema: Parameters<typeof mount<P>>[2],
  hostContext: Record<string, unknown> = {},
) {
  container = document.body.appendChild(document.createElement("div"));
  const [hostSide, widgetSide] = InMemoryTransport.createLinkedPair();
  const calls: { name: string; arguments?: Record<string, unknown> }[] = [];
  const bridge = new AppBridge(null, { name: "Test host", version: "1.0.0" }, { serverTools: {} }, {
    hostContext: { theme: "light", locale: "en-US", ...hostContext },
  });
  bridge.oncalltool = async (params) => {
    calls.push(params as never);
    return { content: [{ type: "text", text: "Recorded" }], structuredContent: receipt };
  };
  const initialized = new Promise<void>((resolve) => { bridge.oninitialized = () => resolve(); });
  await bridge.connect(hostSide);
  mount(name, Component, schema, { container, transport: widgetSide as never, standalone: false });
  await initialized;
  await bridge.sendToolInput({ arguments: {} });
  return { bridge, calls, view: within(container) };
}

afterEach(() => { container?.remove(); setLocale(undefined); });

describe("a widget inside an MCP Apps host", () => {
  it("waits for data, then draws the first tool result", async () => {
    const { bridge, view } = await host("orders", OrdersTable as never, listOrdersResult);
    expect(await view.findByText("Waiting for data")).toBeInTheDocument();
    await bridge.sendToolResult({ content: [{ type: "text", text: "12 orders" }], structuredContent: ordersResult });
    await waitFor(() => expect(view.getByTestId("order-count").textContent).toContain("12 loaded of 37 matching orders"));
  });

  it("draws nothing it cannot vouch for, and recovers when a good result arrives", async () => {
    const { bridge, view } = await host("orders", OrdersTable as never, listOrdersResult);
    await bridge.sendToolResult({ content: [{ type: "text", text: "x" }], structuredContent: { orders: [{ orderId: 5 }] } });
    await waitFor(() => expect(view.getByText("Result unavailable")).toBeInTheDocument());
    await bridge.sendToolResult({ content: [{ type: "text", text: "x" }], isError: true });
    await waitFor(() => expect(view.getByText("Result unavailable")).toBeInTheDocument());
    await bridge.sendToolResult({ content: [], structuredContent: ordersResult });
    await waitFor(() => expect(view.getByTestId("order-count")).toBeInTheDocument());
  });

  it("follows the host's theme and style variables, and drops a variable the host stops sending", async () => {
    const { bridge, view } = await host("sales", SalesChart as never, salesSummaryResult, {
      theme: "dark", styles: { variables: { "--color-background-primary": "#112233" } },
    });
    await bridge.sendToolResult({ content: [], structuredContent: monthSales });
    await view.findByTestId("chart-total");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--color-background-primary")).toBe("#112233");
    await bridge.sendHostContextChange({ theme: "light", styles: { variables: {} as never } });
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
    expect(document.documentElement.style.getPropertyValue("--color-background-primary")).toBe("");
  });

  it("formats money in the host's locale", async () => {
    const { bridge, view } = await host("sales", SalesChart as never, salesSummaryResult, { locale: "de-DE" });
    await bridge.sendToolResult({ content: [], structuredContent: monthSales });
    await view.findByTestId("chart-total");
    expect(view.getByTestId("chart-total").textContent).toBe(money(131_200_000, "USD", true));
    expect(view.getByTestId("chart-total").textContent).toMatch(/1\.312\.000/);
  });

  it("submits the form through the host's tool call and shows the receipt it gets back", async () => {
    const { bridge, calls, view } = await host("order-entry", OrderEntryForm as never, orderFormData);
    await bridge.sendToolResult({ content: [], structuredContent: orderForm });
    const create = await view.findByRole("button", { name: /Create order/ });
    create.click();
    await view.findByText(/recorded for Juniper Market/);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: "create_order", arguments: { customerId: "juniper-market", orderedOn: "2026-09-30", items: [{ productId: "CF-014", quantity: 1 }] } });
  });

  it("loads the next page of orders through the host", async () => {
    const { bridge, calls, view } = await host("orders", OrdersTable as never, listOrdersResult);
    const original = bridge.oncalltool!;
    bridge.oncalltool = async (params, extra) => {
      if (params.name === "list_orders") { calls.push(params as never); return { content: [], structuredContent: { ...ordersResult, nextCursor: null, totalMatching: 37, orders: [{ ...ordersResult.orders[0], orderId: "SO-9999" }] } }; }
      return original(params, extra);
    };
    await bridge.sendToolResult({ content: [], structuredContent: ordersResult });
    (await view.findByRole("button", { name: /Load \d+ more/ })).click();
    await waitFor(() => expect(view.getByTestId("order-count").textContent).toContain("37 orders"));
    expect(calls[0].arguments).toMatchObject({ limit: 30, cursor: "2026-09-25~SO-1075", from: "2026-09-01" });
  });
});

describe("a widget opened on its own", () => {
  it("says it needs a host instead of drawing anything", () => {
    const element = document.body.appendChild(document.createElement("div"));
    mount("orders", OrdersTable as never, listOrdersResult, { container: element });
    return waitFor(() => expect(screen.getByText("Open this widget in an MCP host")).toBeInTheDocument()).finally(() => element.remove());
  });
});
