import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OrdersTable } from "../src/tables";
import { allLoadedOrders, orderRows, ordersResult } from "../src/demo";

const header = () => screen.getByTestId("order-count").textContent;
const bodyRows = () => within(screen.getByRole("table", { name: "Orders" })).getAllByRole("row").slice(1);
const pager = () => document.querySelector(".pager span")?.textContent;

describe("the orders table", () => {
  it("says how many are loaded and how many match, and its rows agree", () => {
    render(<OrdersTable {...ordersResult} />);
    expect(header()).toContain("12 loaded of 37 matching orders");
    expect(header()).toContain("from Sep 1, 2026 · through Sep 30, 2026");
    expect(bodyRows()).toHaveLength(5);
    expect(pager()).toBe("Showing 1–5 of 12 loaded");
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(bodyRows()).toHaveLength(2);
    expect(pager()).toBe("Showing 11–12 of 12 loaded");
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  });

  it("calls a list with nothing more to load by its plain count", () => {
    render(<OrdersTable {...allLoadedOrders} />);
    expect(header()).toBe("12 orders · from Sep 1, 2026 · through Sep 30, 2026");
    expect(screen.queryByRole("button", { name: /load/i })).toBeNull();
    const { unmount } = render(<OrdersTable orders={orderRows.slice(0, 1)} totalMatching={1} />);
    expect(screen.getAllByTestId("order-count").at(-1)?.textContent).toBe("1 order");
    unmount();
  });

  it("shows each total in the company's currency, from whole minor units", () => {
    render(<OrdersTable {...ordersResult} />);
    expect(screen.getAllByText("$1,280.00").length).toBeGreaterThan(0);
  });

  it("sorts by total and returns to the first page", () => {
    render(<OrdersTable {...ordersResult} />);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    fireEvent.click(within(screen.getByRole("table")).getByRole("button", { name: /^Total/ }));
    expect(pager()).toBe("Showing 1–5 of 12 loaded");
    expect(bodyRows()[0].querySelector(".c-total")?.textContent).toBe("$2,340.00");
    fireEvent.click(within(screen.getByRole("table")).getByRole("button", { name: /^Total/ }));
    expect(bodyRows()[0].querySelector(".c-total")?.textContent).toBe("$228.50");
    expect(screen.getByRole("columnheader", { name: /Total/ })).toHaveAttribute("aria-sort", "ascending");
  });

  it("loads the next page through the host with the same filters, and updates both counts", async () => {
    const callServerTool = vi.fn(async () => ({
      content: [], structuredContent: {
        ...ordersResult, orders: [{ ...orderRows[0], orderId: "SO-2000" }, { ...orderRows[1], orderId: "SO-2001" }, orderRows[2]],
        nextCursor: null, totalMatching: 14,
      },
    }));
    render(<OrdersTable {...ordersResult} app={{ callServerTool }} />);
    fireEvent.click(screen.getByRole("button", { name: /Load \d+ more/ }));
    await waitFor(() => expect(header()).toContain("14 orders"));
    expect(callServerTool).toHaveBeenCalledWith({
      name: "list_orders", arguments: { from: "2026-09-01", through: "2026-09-30", limit: 30, cursor: "2026-09-25~SO-1075" },
    });
    expect(pager()).toBe("Showing 1–5 of 14 loaded");
    expect(screen.queryByRole("button", { name: /load/i })).toBeNull();
  });

  it("says so, and keeps what it has, when a page cannot be loaded", async () => {
    const answers = [
      { isError: true, content: [{ type: "text", text: "Could not list orders." }] },
      { content: [], structuredContent: { orders: "nonsense" } },
    ];
    const callServerTool = vi.fn(async () => answers.shift()!);
    render(<OrdersTable {...ordersResult} app={{ callServerTool: callServerTool as never }} />);
    for (const _ of answers.slice()) {
      fireEvent.click(screen.getByRole("button", { name: /Load \d+ more/ }));
      await screen.findByRole("alert");
      expect(header()).toContain("12 loaded of 37 matching orders");
      await waitFor(() => expect(screen.getByRole("button", { name: /Load \d+ more/ })).not.toBeDisabled());
    }
  });

  it("draws a customer name as text, never as page code", () => {
    const hostile = { ...orderRows[0], customerName: "<img src=x onerror=alert(1)>" };
    render(<OrdersTable {...allLoadedOrders} orders={[hostile]} totalMatching={1} />);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getAllByText("<img src=x onerror=alert(1)>").length).toBeGreaterThan(0);
  });

  it("shows a short ID for a generated order and the full one in the tooltip", () => {
    const id = "4f2c9a10-1b7e-4e0a-9d6f-0123456789ab";
    render(<OrdersTable {...allLoadedOrders} orders={[{ ...orderRows[0], orderId: id }]} totalMatching={1} />);
    const cell = screen.getByRole("rowheader", { name: "#4f2c9a10" });
    expect(cell).toHaveAttribute("title", id);
  });

  it("shows an empty state, not a broken table", () => {
    render(<OrdersTable orders={[]} totalMatching={0} />);
    expect(screen.getByText("No orders")).toBeInTheDocument();
  });
});
