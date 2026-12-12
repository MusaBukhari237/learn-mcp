import { afterEach, describe, expect, it, vi } from "vitest";
import { compactMoney, count, dateKey, formatDate, formatDay, formatMonth, minorDigits, money, monthsBetween, percent, setLocale } from "../src/format";

afterEach(() => setLocale(undefined));

describe("money in the currency's own minor unit", () => {
  it("shows 825 cents as $8.25, 825 yen as ¥825 and 825 fils as KWD 0.825", () => {
    expect(minorDigits("USD")).toBe(2);
    expect(minorDigits("JPY")).toBe(0);
    expect(minorDigits("KWD")).toBe(3);
    expect(money(825, "USD")).toBe("$8.25");
    expect(money(825, "JPY")).toContain("825");
    expect(money(825, "JPY")).not.toContain(".");
    expect(money(825, "KWD")).toMatch(/0\.825/);
  });

  it("drops the decimals of a whole amount only when asked, and only when there are none", () => {
    expect(money(13_300_000, "USD", true)).toBe("$133,000");
    expect(money(13_300_050, "USD", true)).toBe("$133,000.50");
    expect(money(13_300_000, "USD")).toBe("$133,000.00");
  });

  it("keeps small amounts apart on a chart axis instead of rounding three ticks to $0.01", () => {
    const ticks = [0, 1, 2].map((cents) => compactMoney(cents, "USD", 2));
    expect(new Set(ticks).size).toBe(3);
  });

  it("follows the host's locale, and goes back when the host drops it", () => {
    expect(money(123456, "EUR")).toBe("€1,234.56");
    setLocale("de-DE");
    expect(money(123456, "EUR")).toMatch(/^1\.234,56\s€$/);
    expect(count(1234567)).toBe("1.234.567");
    setLocale(undefined);
    expect(money(123456, "EUR")).toBe("€1,234.56");
  });

  it("survives a locale it does not know and a currency code it does not know", () => {
    setLocale("not a locale");
    expect(money(100, "USD")).toBe("$1.00");
    expect(() => money(100, "QQQ")).not.toThrow();
  });

  it("builds each formatter once, however many figures it formats", () => {
    const spy = vi.spyOn(Intl, "NumberFormat");
    for (let i = 0; i < 500; i++) money(i, "USD");
    const built = spy.mock.calls.length;
    spy.mockRestore();
    expect(built).toBeLessThanOrEqual(2);
  });

  it("formats a percentage with a fixed number of digits", () => {
    expect(percent(12.5)).toBe("12.5%");
    expect(percent(8, 1)).toBe("8.0%");
  });
});

describe("calendar days are the same day for everyone", () => {
  it("formats an ISO day in UTC, whatever the time zone of the browser", () => {
    const original = process.env.TZ;
    for (const zone of ["Pacific/Honolulu", "Asia/Karachi", "Pacific/Kiritimati"]) {
      process.env.TZ = zone;
      expect(formatDay("2026-09-01")).toBe("Sep 1");
      expect(formatDay("2026-12-31", true)).toBe("Dec 31, 2026");
    }
    process.env.TZ = original;
  });

  it("names a month, and refuses a date that is not on the calendar", () => {
    expect(formatMonth("2026-09")).toBe("Sep 2026");
    expect(formatMonth("2026-09", false)).toBe("Sep");
    expect(formatDate("2026-02-30")).toBe("2026-02-30");
    expect(formatDate("not a date")).toBe("not a date");
    expect(formatDate("2026-09")).toBe("Sep 2026");
    expect(formatDate("2026-09-02")).toBe("Sep 2");
  });

  it("sorts days and months as time, and fills the months between two", () => {
    expect(dateKey("2026-09-02")).toBeGreaterThan(dateKey("2026-09-01"));
    expect(dateKey("2026-10")).toBeGreaterThan(dateKey("2026-09-30"));
    expect(monthsBetween("2025-11", "2026-02")).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(monthsBetween("2026-02", "2025-11")).toEqual([]);
  });
});
