import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { rpcRequest } from "../test/rpc.ts";

// Level 4 of verification: compares what the server answers with the answers a person worked out
// another way, in verification/oracle.md. This script never computes an expected answer itself.

export interface OracleCase { id: string; as: string; question: string; tool: string; args: Record<string, unknown>; read: string; answer: string; how: string }
export interface ToolAnswer { isError?: boolean | undefined; structuredContent?: unknown }

/** Reads the case table: ID | As | Question | Call | Read | Answer | How. */
export function parseOracle(markdown: string): OracleCase[] {
  return markdown.split(/\r?\n/).filter((line) => /^\|\s*O\d+\s*\|/.test(line)).map((line) => {
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 7) throw new Error(`Expected seven columns: ${line}`);
    const [id, as, question, call, read, answer, how] = cells;
    const parts = /^`([a-z_]+) (\{.*\})`$/.exec(call);
    if (!parts || !["A", "B"].includes(as)) throw new Error(`${id}: check the As and Call columns.`);
    return { id, as, question, tool: parts[1], args: JSON.parse(parts[2]) as Record<string, unknown>, read: read.replaceAll("`", ""), answer, how };
  });
}

/** Follows a dotted path such as rows.0.value. "length" counts a list and "isError" is the refusal flag. */
export function readPath(result: ToolAnswer, path: string): string {
  if (path === "isError") return String(result.isError === true);
  if (result.isError) return "tool error";
  let value: unknown = result.structuredContent;
  for (const key of path.split(".")) value = (value as Record<string, unknown> | null | undefined)?.[key];
  return value === undefined ? "nothing at this path" : String(value);
}

/** The match rule: the same text exactly, so money must agree to the last minor unit. */
export function compare(testCase: OracleCase, result: ToolAnswer) {
  const actual = readPath(result, testCase.read);
  if (!testCase.answer || !testCase.how) return { ...testCase, actual, status: "not worked out" };
  return { ...testCase, actual, status: actual === testCase.answer ? "match" : "MISMATCH" };
}

async function main() {
  const { ORACLE_MCP_URL, ORACLE_TOKEN_A, ORACLE_TOKEN_B } = process.env;
  const url = new URL(ORACLE_MCP_URL ?? "");
  if (url.protocol !== "https:" || url.pathname !== "/mcp") throw new Error("Set ORACLE_MCP_URL to an https /mcp URL.");
  if (!ORACLE_TOKEN_A || !ORACLE_TOKEN_B || ORACLE_TOKEN_A === ORACLE_TOKEN_B) throw new Error("Set tokens for two different test users.");
  const cases = parseOracle(readFileSync(new URL("../verification/oracle.md", import.meta.url), "utf8"));
  // A case nobody has answered stops the run before the server's figure can be seen and copied.
  const open = cases.filter((item) => !item.answer || !item.how).map((item) => item.id);
  if (!cases.length || open.length) throw new Error(`Work these out first: ${open.join(", ") || "no cases found"}`);
  const results = [];
  for (const [index, item] of cases.entries()) {
    const request = rpcRequest("tools/call", { name: item.tool, arguments: item.args }, index + 1, url.origin);
    request.headers.set("authorization", `Bearer ${item.as === "A" ? ORACLE_TOKEN_A : ORACLE_TOKEN_B}`);
    const response = await fetch(request, { redirect: "error" });
    const body = await response.json() as { result?: ToolAnswer; error?: { message: string } };
    if (!response.ok || !body.result) throw new Error(`${item.id}: HTTP ${response.status} ${body.error?.message ?? ""}`);
    results.push(compare(item, body.result));
  }
  console.log(`# Oracle run\n\n${new Date().toISOString()} · ${url.hostname}\n\n| ID | As | Oracle | Server | Result |\n| --- | --- | --- | --- | --- |`);
  for (const r of results) console.log(`| ${r.id} | ${r.as} | ${r.answer} | ${r.actual} | ${r.status} |`);
  if (results.some((r) => r.status !== "match")) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
