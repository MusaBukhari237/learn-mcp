import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { postgres, inTenant, type Sql } from "../src/db.ts";
import { chooseEmbedder } from "./embedder-choice.ts";
import { loadPolicies, parsePolicyFile } from "../src/policies.ts";

// npm run embed -- <organization-id> <demo-harbor|demo-ridge> [--embedder test]
// Splits the chosen policy file into one passage per rule, embeds each rule and each product
// description with bge-m3, and loads them for that company. Run it against one database at a time:
// STOCKROOM_OWNER_URL is the owner URL of the database that company lives in.

const args = process.argv.slice(2);
const flag = args.indexOf("--embedder");
const useTest = flag >= 0 && args[flag + 1] === "test";
const [orgId, set] = args.filter((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--embedder");
const url = process.env.STOCKROOM_OWNER_URL;
if (!orgId || !url || !["demo-harbor", "demo-ridge"].includes(set ?? "")) {
  throw new Error("Set STOCKROOM_OWNER_URL in .env and run npm run embed -- <organization-id> <demo-harbor|demo-ridge>.");
}
const documents = parsePolicyFile(await readFile(join(import.meta.dirname, "..", "policies", `${set}.md`), "utf8"));
const embedder = chooseEmbedder(useTest);

const client = postgres(url);
try {
  await client.connect();
  const transaction = async <T>(org: string, fn: (sql: Sql) => Promise<T>) => {
    await client.query("BEGIN");
    try {
      const result = await inTenant(client, org, (sql) => fn(sql));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  };
  const done = await loadPolicies(transaction, orgId, "embed-script", documents, embedder);
  console.log(`Loaded ${done.passages} passages in ${done.documents} documents and embedded ${done.products} products (${embedder.name}).`);
} finally {
  await client.end();
}
