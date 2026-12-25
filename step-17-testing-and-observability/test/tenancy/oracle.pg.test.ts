import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compare, parseOracle, readPath } from "../../scripts/verify-oracle";
import { createWorld, people } from "./world";

// The oracle's answers belong to a person. These tests only prove that the comparison can be trusted:
// every case reaches a real figure as the right test user, and a wrong answer is caught.

const cases = parseOracle(readFileSync("verification/oracle.md", "utf8"));
let world: Awaited<ReturnType<typeof createWorld>>;
beforeAll(async () => { world = await createWorld(); });
afterAll(async () => { await world?.close(); });

const ask = async (item: { as: string; tool: string; args: Record<string, unknown> }) => {
  const { result } = await world.rpc(item.as === "A" ? people.harborAdmin : people.ridgeAdmin, "tools/call", { name: item.tool, arguments: item.args });
  return result ?? {};
};

describe("the business oracle", () => {
  it("has at least ten cases, asked as both companies", () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
    expect(new Set(cases.map((item) => item.as))).toEqual(new Set(["A", "B"]));
  });

  it.each(cases)("$id reads a real value", async (item) => {
    expect(["nothing at this path", "tool error"]).not.toContain(readPath(await ask(item), item.read));
  });

  it("matches the same text, and catches a wrong or missing answer", async () => {
    const result = await ask(cases[0]);
    const actual = readPath(result, cases[0].read);
    const status = (answer: string, how = "planted") => compare({ ...cases[0], answer, how }, result).status;
    expect(status(actual)).toBe("match");
    expect(status(String(Number(actual) + 1))).toBe("MISMATCH");
    expect(status("")).toBe("not worked out");
    expect(status(actual, "")).toBe("not worked out");
  });

  it("does not hide a refusal behind an empty value", () => {
    expect(readPath({ isError: true }, "rows.0.value")).toBe("tool error");
    expect(readPath({ isError: true }, "isError")).toBe("true");
    expect(readPath({ structuredContent: {} }, "rows.0.value")).toBe("nothing at this path");
  });
});
