import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

// The built files are what the Worker serves, so they are tested as built: one self-contained page
// each, nothing loaded from outside, and they start without an error. `npm run build:widgets` writes them.

const dist = join(import.meta.dirname, "../dist");
const widgets = ["orders", "sales", "order-entry", "task-status"] as const;
const html = Object.fromEntries(widgets.map((name) => [name, readFileSync(join(dist, name + ".html"), "utf8")]));

/** The most each widget may weigh over the wire. A page that grows past it should be looked at, not waved through. */
const gzipBudget = 150 * 1024;

describe.each(widgets)("the %s bundle", (name) => {
  const page = html[name];

  it("is one HTML file with its script and styles inline and nothing loaded from outside", () => {
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(page).not.toMatch(/<link\b/i);
    expect(page).not.toMatch(/<(img|iframe|video|audio|source|embed|object)\b[^>]*\s(src|data)=/i);
    expect(page).not.toMatch(/@import/);
    expect(page).not.toMatch(/url\(\s*["']?(https?:)?\/\//i);
  });

  it("forbids every kind of request in its own content security policy", () => {
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(page)?.[1] ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'unsafe-inline'");
    expect(policy).not.toMatch(/connect-src|unsafe-eval|https?:|\*/);
  });

  it("carries both colour schemes, and a layout rule for narrow chat columns", () => {
    expect(page).toContain("[data-theme=dark]");
    expect(page).toMatch(/@container/);
    expect(page).toMatch(/prefers-reduced-motion/);
  });

  it("stays under its size budget", () => {
    expect(gzipSync(page, { level: 9 }).length).toBeLessThan(gzipBudget);
  });

  it("starts, draws its waiting message, and throws nothing", async () => {
    const errors: unknown[] = [];
    const dom = new JSDOM(page, {
      runScripts: "dangerously", pretendToBeVisual: true, url: "https://widget.test/",
      beforeParse(window) {
        window.addEventListener("error", (event) => errors.push(event.error ?? event.message));
        (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(dom.window.document.getElementById("root")?.textContent).toContain("Open this widget in an MCP host");
    expect(errors).toEqual([]);
    dom.window.close();
  });
});

describe("the four together", () => {
  it("are different pages, each with only the screens it needs", () => {
    expect(new Set(Object.values(html)).size).toBe(4);
    expect(html.orders).toContain("Load ");
    expect(html.orders).not.toContain("New sales order");
    expect(html["order-entry"]).toContain("New sales order");
    expect(html["order-entry"]).not.toContain("Revenue by customer");
    expect(html.sales).toContain("Revenue by customer");
    expect(html["task-status"]).toContain("Report steps");
    expect(html["task-status"]).not.toContain("New sales order");
    expect(html.orders).not.toContain("Report steps");
  });
});
