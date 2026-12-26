import { afterEach, expect, it, vi } from "vitest";
import { checkout } from "../src/checkout";
import type { CompanySql } from "../src/db";

const saved: unknown[][] = [];
const db = (async (work: (sql: unknown, org: string) => unknown) =>
  work({ query: async (_text: string, values: unknown[]) => { saved.push(values); return { rows: [] }; } }, "org_a")) as unknown as CompanySql;
// Building a real Request makes the Workers runtime check the options, which a plain mock would accept.
const stripe = (response: () => Response) => vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { new Request(url, init); return response(); });
afterEach(() => { vi.unstubAllGlobals(); saved.length = 0; });

it("opens a sandbox checkout with options the Workers runtime accepts", async () => {
  stripe(() => Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1", livemode: false }));
  expect(await checkout(db, "sk_test_x", "https://example.com", "team")).toContain("https://checkout.stripe.com/");
  expect(saved).toEqual([["org_a", "cs_test_1", "team"]]);
});
it("refuses a redirect, a live session and a live key", async () => {
  stripe(() => new Response(null, { status: 303, headers: { location: "https://example.com" } }));
  await expect(checkout(db, "sk_test_x", "https://example.com", "team")).rejects.toThrow("Checkout unavailable");
  stripe(() => Response.json({ id: "cs_live_1", url: "https://checkout.stripe.com/c/pay/cs_live_1", livemode: true }));
  await expect(checkout(db, "sk_test_x", "https://example.com", "team")).rejects.toThrow();
  await expect(checkout(db, "sk_live_x", "https://example.com", "team")).rejects.toThrow("Sandbox required");
  expect(saved).toEqual([]);
});
