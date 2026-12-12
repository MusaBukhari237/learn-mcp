import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { businessTables } from "./matrix";

// A source-level check: every SQL string in src/ that reads or writes a business table
// must filter or set org_id. It catches a forgotten WHERE even though row-level security
// would hide the other company's rows at run time.
const tableNames = businessTables.map((name) => name.split(".").pop()!);

export function queriesMissingOrg(source: string) {
  const strings = source.match(/`[^`]*`/g) ?? [];
  return strings.filter((text) => tableNames.some((table) =>
    new RegExp(String.raw`\b(FROM|JOIN|INTO|UPDATE)\s+(\w+\.)?${table}\b`, "i").test(text))
    && !/\borg_id\b/.test(text));
}

it("finds no business query in src/ without an org_id", async () => {
  const dir = join(import.meta.dirname, "../../src");
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".ts"))) {
    expect(queriesMissingOrg(await readFile(join(dir, file), "utf8")), file).toEqual([]);
  }
});

it("catches a planted query with no org_id", () => {
  const planted = "const q = `SELECT order_id FROM orders ORDER BY order_id`; const ok = `SELECT 1 FROM orders WHERE org_id = $1`;";
  expect(queriesMissingOrg(planted)).toEqual(["`SELECT order_id FROM orders ORDER BY order_id`"]);
});
