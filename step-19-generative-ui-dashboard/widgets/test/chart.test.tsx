import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { monthlyPoints, SalesChart, TrendChart } from "../src/metrics";
import { compactMoney } from "../src/format";
import { customerSales, monthSales } from "../src/demo";

const total = (rows: { value: string }[]) => rows.reduce((sum, row) => sum + Number(row.value), 0);

describe("the sales chart for months", () => {
  it("fills a month with no sales as zero, so the line is honest about the gap", () => {
    const points = monthlyPoints(monthSales.rows)!;
    expect(points).toHaveLength(12);
    expect(points.find((point) => point.date === "2026-02")?.cents).toBe(0);
    expect(points.map((point) => point.date)).toEqual([...points.map((point) => point.date)].sort());
  });

  it("states a total and a period count that match the rows, in the chart and in its data table", () => {
    render(<SalesChart {...monthSales} />);
    expect(screen.getByTestId("chart-total").textContent).toBe("$1,312,000");
    expect(total(monthSales.rows)).toBe(131_200_000);
    expect(screen.getByTestId("chart-count").textContent).toBe("12 periods · Oct 2025 to Sep 2026");
    const table = screen.getByTestId("chart-table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(1 + 12 + 1);
    expect(within(table).getByRole("row", { name: /Total/ })).toHaveTextContent("$1,312,000.00");
    expect(within(table).getByRole("row", { name: /Feb 2026/ })).toHaveTextContent("$0.00");
  });

  it("lets a keyboard user walk the points, with a spoken value on each", () => {
    render(<SalesChart {...monthSales} />);
    const points = screen.getAllByRole("img");
    expect(points).toHaveLength(12);
    points[0].focus();
    expect(points[0]).toHaveAttribute("aria-label", "Oct 2025, $96,000.00");
    fireEvent.keyDown(points[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(points[1]);
    fireEvent.keyDown(points[1], { key: "End" });
    expect(document.activeElement).toBe(points[11]);
    expect(document.querySelector(".tip")?.textContent).toContain("Sep 2026");
    fireEvent.keyDown(points[11], { key: "Escape" });
    expect(document.querySelector(".tip")).toBeNull();
  });

  it("switches between a line and bars", () => {
    render(<SalesChart {...monthSales} />);
    expect(document.querySelectorAll('rect[fill="var(--accent)"]')).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Bar chart" }));
    expect(document.querySelectorAll('rect[fill="var(--accent)"]')).toHaveLength(12);
  });

  it("draws a comparison period only when it lines up point for point", () => {
    const points = [{ date: "2026-08", cents: 100 }, { date: "2026-09", cents: 150 }];
    const { rerender } = render(<TrendChart points={points} previous={[{ date: "2026-06", cents: 50 }, { date: "2026-07", cents: 100 }]} />);
    expect(screen.getByRole("button", { name: /Previous period/ })).toBeInTheDocument();
    expect(within(screen.getByTestId("chart-table")).getAllByRole("columnheader")).toHaveLength(3);
    rerender(<TrendChart points={points} previous={[{ date: "2026-06", cents: 50 }]} />);
    expect(screen.queryByRole("button", { name: /Previous period/ })).toBeNull();
  });

  it("labels every axis tick differently, even for a cent", () => {
    render(<TrendChart points={[{ date: "2026-09-01", cents: 1 }]} />);
    const ticks = [...document.querySelectorAll(".plot svg g[aria-hidden] text")].map((text) => text.textContent).slice(0, -1);
    expect(new Set(ticks).size).toBe(ticks.length);
    expect(compactMoney(1, "USD", 2)).toBe("$0.01");
  });
});

describe("the sales chart for customers, products, and months that were cut off", () => {
  it("ranks customers with a bar each, and the header agrees with the rows", () => {
    render(<SalesChart {...customerSales} />);
    expect(screen.getByTestId("chart-count").textContent).toContain("The 4 largest customers");
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByTestId("chart-total").textContent).toBe("$77,170");
    expect(screen.getByText("juniper-market: Juniper Market")).toBeInTheDocument();
  });

  it("does not draw a trend over months it only partly has", () => {
    render(<SalesChart {...monthSales} capped />);
    expect(screen.queryByTestId("chart-table")).toBeNull();
    expect(screen.getByTestId("chart-count").textContent).toContain("The 11 largest months");
    expect(screen.getByText("Sep 2026")).toBeInTheDocument();
  });

  it("explains an empty result instead of drawing an empty chart", () => {
    render(<SalesChart by="month" rows={[]} capped={false} />);
    expect(screen.getByText("No sales to chart")).toBeInTheDocument();
  });

  it("draws a customer name as text, never as page code", () => {
    render(<SalesChart by="customer" capped={false} rows={[{ label: "<b onmouseover=alert(1)>x</b>", value: "100" }]} />);
    expect(document.querySelector("b")).toBeNull();
  });
});
