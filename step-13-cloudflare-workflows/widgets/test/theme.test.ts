import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Light and dark are two sets of tokens in theme.css. These tests read them and measure the
// contrast the way WCAG does, so a colour change that makes a screen hard to read fails here.

const css = readFileSync(join(import.meta.dirname, "../src/theme.css"), "utf8");

// #fff is #ffffff.
const full = (hex: string) => hex.length === 4 ? "#" + [...hex.slice(1)].map((c) => c + c).join("") : hex;

function tokens(block: RegExp): Record<string, string> {
  const body = css.match(block)?.[1] ?? "";
  return Object.fromEntries([...body.matchAll(/--([a-z0-9]+):\s*(#[0-9a-fA-F]{3,6})\b/g)].map(([, name, hex]) => [name, full(hex)]));
}
const light = tokens(/:root, \[data-theme\] \{([^}]*)\}/);
const dark = { ...light, ...tokens(/\[data-theme=dark\] \{([^}]*)\}/) };

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const themes: Record<string, Record<string, string>> = { light: { ...light, button: "#4549cc", onButton: "#ffffff" }, dark: { ...dark, button: dark.blue, onButton: "#14172e" } };

describe.each(Object.entries(themes))("%s theme", (_name, t) => {
  it("reads at 4.5:1 or better wherever text sits on a surface", () => {
    for (const [text, ground] of [
      ["ink", "surface"], ["ink", "page"], ["dim", "surface"], ["dim", "secondary"], ["blue", "surface"],
      ["green", "mint"], ["amber", "cream"], ["red", "blush"], ["green", "surface"], ["red", "surface"], ["amber", "surface"],
      ["onButton", "button"],
    ] as const) {
      expect(contrast(t[text], t[ground]), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("draws chart lines, input borders and focus rings at 3:1 against the card", () => {
    for (const graphic of ["stroke", "compare", "blue"] as const) {
      expect(contrast(t[graphic], t.surface), graphic).toBeGreaterThanOrEqual(3);
    }
  });

  it("has twelve series colours, all different, each at 3:1 or better against the card", () => {
    const series = Array.from({ length: 12 }, (_, i) => t[`s${i}`]);
    expect(series.every(Boolean)).toBe(true);
    expect(new Set(series).size).toBe(12);
    series.forEach((colour, i) => expect(contrast(colour, t.surface), `s${i}`).toBeGreaterThanOrEqual(3));
  });
});

describe("theming", () => {
  it("defines light tokens on the root and dark tokens under data-theme=dark", () => {
    expect(css).toMatch(/\[data-theme=dark\]/);
    expect(light.surface).not.toBe(dark.surface);
    expect(luminance(light.surface)).toBeGreaterThan(luminance(dark.surface));
  });

  it("lets the host override the page's colours, type and radius through its own variables", () => {
    for (const hostVariable of ["--color-background-primary", "--color-text-primary", "--color-border-primary", "--font-sans", "--border-radius-lg"]) {
      expect(css).toContain(hostVariable);
    }
  });

  it("stops motion for people who ask for less, and respects forced colours", () => {
    expect(css).toMatch(/prefers-reduced-motion:reduce/);
    expect(css).toMatch(/forced-colors:active/);
  });
});
