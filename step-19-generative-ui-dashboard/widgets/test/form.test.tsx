import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createOrderInput } from "../src/contracts";
import { OrderEntryForm } from "../src/forms";
import { orderForm } from "../src/demo";

const receipt = { orderId: "4f2c9a10-1b7e-4e0a-9d6f-0123456789ab", lines: 1, totalCents: "4900" };
const ok = (structuredContent: unknown = receipt) => ({ content: [{ type: "text" as const, text: "Recorded" }], structuredContent: structuredContent as Record<string, unknown> });
const create = () => screen.getByRole("button", { name: /Create order/ });
const quantity = () => screen.getByLabelText("Quantity") as HTMLInputElement;

function setup(callServerTool: (...args: never[]) => Promise<unknown>, props = {}) {
  const app = { callServerTool: vi.fn(callServerTool) };
  render(<OrderEntryForm {...orderForm} initialQty={2} app={app as never} {...props} />);
  return app;
}

describe("the order form", () => {
  it("sends one valid create_order request through the host, with no company or user in it", async () => {
    const app = setup(async () => ok());
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "linden-co" } });
    fireEvent.change(screen.getByLabelText("Product"), { target: { value: "TE-203" } });
    fireEvent.click(create());
    await screen.findByText(/recorded for Linden & Co\./);
    expect(app.callServerTool).toHaveBeenCalledTimes(1);
    const call = (app.callServerTool.mock.calls[0] as unknown[])[0] as { name: string; arguments: unknown };
    expect(call.name).toBe("create_order");
    expect(call.arguments).toEqual({ customerId: "linden-co", orderedOn: "2026-09-30", items: [{ productId: "TE-203", quantity: 2 }] });
    expect(createOrderInput.safeParse(call.arguments).success).toBe(true);
  });

  it("estimates the total, then shows the server's total from the receipt", async () => {
    setup(async () => ok());
    expect(document.querySelector("output")?.textContent).toBe("$49.00");
    fireEvent.click(create());
    await screen.findByText(/recorded/);
    expect(document.querySelector("output")?.textContent).toBe("$49.00");
    expect(screen.getByText("Order total (from the server)")).toBeInTheDocument();
  });

  it("does not say the order was placed when the server sends no receipt", async () => {
    setup(async () => ({ content: [{ type: "text", text: "Pending" }], structuredContent: { status: "pending" } }));
    fireEvent.click(create());
    expect((await screen.findByRole("alert")).textContent).toContain("did not confirm the order");
    expect(screen.queryByText(/recorded/)).toBeNull();
    expect(create()).toBeEnabled();
    expect(quantity().value).toBe("2");
  });

  it("does not take { success: true } for a receipt either, because it names no order", async () => {
    setup(async () => ok({ success: true }));
    fireEvent.click(create());
    expect((await screen.findByRole("alert")).textContent).toContain("did not confirm");
    expect(screen.queryByText(/recorded/)).toBeNull();
  });

  it("shows a declined order's reason, keeps the values and unlocks the form for another try", async () => {
    setup(async () => ({ isError: true, content: [{ type: "text", text: "A customer or product is unavailable. Check the IDs and try again." }] }));
    fireEvent.change(quantity(), { target: { value: "13" } });
    fireEvent.click(create());
    expect((await screen.findByRole("alert")).textContent).toContain("unavailable");
    expect(quantity().value).toBe("13");
    expect(create()).toBeEnabled();
    expect(screen.queryByText(/recorded/)).toBeNull();
  });

  it("treats a failed call as unconfirmed and warns that a blind retry can double the order", async () => {
    setup(async () => { throw new Error("network"); });
    fireEvent.click(create());
    expect((await screen.findByRole("alert")).textContent).toContain("Check recent orders before trying again");
  });

  it("checks the quantity before it asks the host for anything", () => {
    const app = setup(async () => ok());
    for (const bad of ["0", "-3", "2.5", "1e3", "", "10001", "abc"]) {
      fireEvent.change(quantity(), { target: { value: bad } });
      expect(create()).toBeDisabled();
      expect(quantity()).toHaveAttribute("aria-invalid", "true");
    }
    fireEvent.change(quantity(), { target: { value: "10000" } });
    expect(create()).toBeEnabled();
    fireEvent.keyDown(quantity(), { key: "Enter" });
    expect(app.callServerTool).toHaveBeenCalledTimes(1);
  });

  it("sends one request however many times the button or Enter is pressed", async () => {
    let finish!: () => void;
    const app = setup(() => new Promise((resolve) => { finish = () => resolve(ok()); }));
    const button = create();
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.keyDown(quantity(), { key: "Enter" });
    expect(app.callServerTool).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Creating/ })).toHaveAttribute("aria-busy", "true");
    await act(async () => { finish(); });
    await screen.findByText(/recorded/);
    expect(app.callServerTool).toHaveBeenCalledTimes(1);
  });

  it("moves focus to the confirmation, and back to the first field to start another order", async () => {
    setup(async () => ok());
    fireEvent.click(create());
    await screen.findByText(/recorded/);
    const status = document.querySelector(".complete") as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(status));
    fireEvent.click(screen.getByRole("button", { name: "Start another order" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Customer")));
    expect(create()).toBeEnabled();
    expect(quantity().value).toBe("2");
    expect(screen.queryByText(/recorded/)).toBeNull();
  });

  it("sets the order date from the server's day, not the browser's clock", () => {
    setup(async () => ok());
    expect((screen.getByLabelText("Order date") as HTMLInputElement).value).toBe("2026-09-30");
    fireEvent.change(screen.getByLabelText("Order date"), { target: { value: "" } });
    expect(create()).toBeDisabled();
  });

  it("explains an empty catalog, and says when the list it shows is cut short", () => {
    const { unmount } = render(<OrderEntryForm {...orderForm} customers={[]} app={{ callServerTool: vi.fn() } as never} />);
    expect(screen.getByText("No customers yet")).toBeInTheDocument();
    unmount();
    render(<OrderEntryForm {...orderForm} moreCustomers app={{ callServerTool: vi.fn() } as never} />);
    expect(screen.getByText(/Showing the first 4 customers/)).toBeInTheDocument();
  });
});
