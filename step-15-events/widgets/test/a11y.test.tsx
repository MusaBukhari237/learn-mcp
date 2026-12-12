import axe from "axe-core";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Dashboard } from "../src/dashboard";
import { allLoadedOrders, customerSales, monthSales, orderForm, ordersResult, reportApproving, reportCancelled, reportPublished, reportRunning } from "../src/demo";
import { OrderEntryForm } from "../src/forms";
import { SalesChart } from "../src/metrics";
import { OrdersTable } from "../src/tables";
import { TaskStatus } from "../src/tasks";

// axe checks the rules a browser-less run can see: names, roles, labels, table structure and landmarks.
// Colour contrast needs real layout, so theme.test.ts measures the colour tokens instead.

const app = { callServerTool: vi.fn() } as never;
const views = {
  "orders table": () => <OrdersTable {...ordersResult} app={app} />,
  "orders table, every order loaded": () => <OrdersTable {...allLoadedOrders} />,
  "sales chart over months": () => <SalesChart {...monthSales} />,
  "sales ranking": () => <SalesChart {...customerSales} />,
  "empty sales chart": () => <SalesChart by="month" rows={[]} capped={false} />,
  "order form": () => <OrderEntryForm {...orderForm} app={app} />,
  "report task, running": () => <TaskStatus {...reportRunning} app={app} />,
  "report task, waiting for approval": () => <TaskStatus {...reportApproving} />,
  "report task, published": () => <TaskStatus {...reportPublished} />,
  "report task, cancelled": () => <TaskStatus {...reportCancelled} />,
  "dashboard": () => <Dashboard parts={[
    { type: "kpi", props: { label: "Orders", value: "380", delta: 8, sparkline: [1, 3, 2] } },
    { type: "breakdown", props: { title: "By channel", segments: [{ label: "A", value: 3 }, { label: "B", value: 1 }] } },
    { type: "abstain", props: { title: "No forecast", reason: "Not enough history." } },
  ]} />,
};

describe.each(["light", "dark"])("with data-theme=%s", (theme) => {
  it.each(Object.entries(views))("%s has no accessibility violations", async (_name, view) => {
    document.documentElement.dataset.theme = theme;
    const { container } = render(view());
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target}`)).toEqual([]);
  });
});
