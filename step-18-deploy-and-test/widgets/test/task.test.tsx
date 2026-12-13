import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportStatusResult } from "../src/contracts";
import { reportApproving, reportCancelled, reportConfirming, reportPublished, reportRunning } from "../src/demo";
import { TaskStatus } from "../src/tasks";

const steps = () => within(screen.getByRole("list", { name: "Report steps" })).getAllByRole("listitem");
const states = () => steps().map((item) => item.getAttribute("data-state"));

describe("the sales report task widget", () => {
  it("lists the steps of an 18-month report and marks the one in progress", () => {
    render(<TaskStatus {...reportRunning} />);
    expect(steps().map((item) => item.textContent?.replace(/^[0-9]/, ""))).toEqual([
      "Queued, done", "Confirm the size, done", "Read orders, in progress", "Calculate totals, not started", "Approval, not started", "Published, not started",
    ]);
    expect(states()).toEqual(["done", "done", "now", "next", "next", "next"]);
    expect(screen.getByTestId("task-period").textContent).toBe("2025-01 to 2026-06 · 18 months");
    expect(screen.getAllByText("Reading orders").length).toBeGreaterThan(0);
  });

  it("leaves out the confirmation step for a report of a year or less", () => {
    render(<TaskStatus {...reportRunning} from="2026-01" to="2026-12" />);
    expect(steps().map((item) => item.textContent?.replace(/, .*/, ""))).not.toContain("Confirm the size");
    expect(screen.getByTestId("task-period").textContent).toBe("2026-01 to 2026-12 · 12 months");
  });

  it("says who it waits for", () => {
    // The host mounts a fresh widget for each result, so each screen is its own render.
    const first = render(<TaskStatus {...reportConfirming} />);
    expect(screen.getByText("Waiting for the requester to confirm")).toBeInTheDocument();
    first.unmount();
    const second = render(<TaskStatus {...reportApproving} />);
    expect(screen.getByText("Waiting for approval")).toBeInTheDocument();
    second.unmount();
    render(<TaskStatus {...reportApproving} approvalRecorded />);
    expect(screen.getByText("Approved, publishing")).toBeInTheDocument();
  });

  it("shows the finished report, and every count in a header matches the rows under it", () => {
    render(<TaskStatus {...reportPublished} />);
    expect(screen.getByTestId("task-total").textContent).toBe("$482,500");
    expect(within(screen.getByTestId("task-summary")).getByText("1,240 orders")).toBeInTheDocument();
    for (const [title, rows] of [["By month", 5], ["Top products", 2], ["Top customers", 2]] as const) {
      const section = screen.getByRole("region", { name: title });
      expect(within(section).getByRole("heading").textContent).toContain(`(${rows})`);
      expect(within(section).getAllByRole("row")).toHaveLength(rows);
    }
    expect(states().every((state) => state === "done")).toBe(true);
  });

  it("shows why a report did not finish, in place of the steps", () => {
    render(<TaskStatus {...reportCancelled} />);
    expect(screen.getByRole("status").textContent).toContain("The task was cancelled by request.");
    expect(screen.queryByRole("list", { name: "Report steps" })).toBeNull();
  });
});

describe("asking the server again", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("polls get_report_status until the report ends, then stops", async () => {
    const callServerTool = vi.fn()
      .mockResolvedValueOnce({ content: [], structuredContent: { ...reportRunning, phase: "calculating_totals" } })
      .mockResolvedValue({ content: [], structuredContent: reportPublished });
    render(<TaskStatus {...reportRunning} app={{ callServerTool }} pollMs={1000} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(callServerTool).toHaveBeenCalledWith({ name: "get_report_status", arguments: { runId: reportRunning.runId } });
    expect(screen.getAllByText("Calculating totals").length).toBeGreaterThan(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByTestId("task-total")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(callServerTool).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });

  it("keeps what it has and says so when an answer cannot be read", async () => {
    const callServerTool = vi.fn().mockResolvedValue({ content: [], structuredContent: { phase: "nonsense" } });
    render(<TaskStatus {...reportRunning} app={{ callServerTool }} pollMs={1000} />);
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(screen.getByRole("alert").textContent).toContain("could not be read");
    expect(screen.getAllByText("Reading orders").length).toBeGreaterThan(0);
  });
});

describe("the contract", () => {
  it("accepts every sample and refuses a report with an unknown phase", () => {
    for (const sample of [reportRunning, reportConfirming, reportApproving, reportCancelled, reportPublished]) {
      expect(reportStatusResult.safeParse(sample).success).toBe(true);
    }
    expect(reportStatusResult.safeParse({ ...reportRunning, phase: "done" }).success).toBe(false);
    expect(reportStatusResult.safeParse({ ...reportRunning, from: "2025-13" }).success).toBe(false);
  });
});
