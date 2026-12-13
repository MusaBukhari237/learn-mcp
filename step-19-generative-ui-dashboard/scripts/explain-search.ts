import { join } from "node:path";
import { deterministicVector, toVector } from "../src/embedder.ts";
import { createLocalDatabase } from "./local-database.ts";

// Shows what the planner does with the HNSW index on policy_passages: at the size of the demo data,
// and again after loading synthetic passages. Run it with `npm run explain:search`.
const rows = Number(process.argv[2] ?? 3000);
const db = await createLocalDatabase();
const plan = async (label: string) => {
  const query = `EXPLAIN SELECT document_id, line FROM policy_passages WHERE org_id = 'demo-harbor' ORDER BY embedding <=> '${toVector(deterministicVector("discount for a new customer"))}'::vector LIMIT 3`;
  const result = await db.query<{ "QUERY PLAN": string }>(query);
  console.log(`${label}\n${result.rows.map((row) => "  " + row["QUERY PLAN"]).join("\n")}\n`);
};
try {
  const { loadPolicies, parsePolicyFile } = await import("../src/policies.ts");
  const { deterministicEmbedder } = await import("../src/embedder.ts");
  const { asOwner } = await import("./local-database.ts");
  const { readFile } = await import("node:fs/promises");
  const documents = parsePolicyFile(await readFile(join(import.meta.dirname, "..", "policies", "demo-harbor.md"), "utf8"));
  await loadPolicies(asOwner(db), "demo-harbor", "explain", documents, deterministicEmbedder);
  await db.exec("ANALYZE policy_passages");
  await plan("A. 15 passages (the demo data):");
  await db.exec("SET enable_seqscan = off");
  await plan("B. same data, sequential scans switched off, to show the index can be used:");
  await db.exec("RESET enable_seqscan");

  await db.exec("SELECT setseed(0.42)");
  await db.exec(`
    INSERT INTO policy_documents (org_id, document_id, title, updated_by)
    SELECT 'demo-harbor', 'synthetic-' || d, 'Synthetic ' || d, 'explain' FROM generate_series(1, ${Math.ceil(rows / 50)}) d;
    INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
    SELECT 'demo-harbor', 'synthetic-' || ((n - 1) / 50 + 1), (n - 1) % 50 + 1, 'synthetic rule ' || n,
      (SELECT array_agg(random()::real) FROM generate_series(1, 1024) WHERE n > 0)::vector
    FROM generate_series(1, ${rows}) n;
    ANALYZE policy_passages;`);
  await plan(`C. ${rows + 15} passages, the planner's own choice:`);
  const size = await db.query<{ n: number; table: string; index: string }>("SELECT count(*)::int AS n, pg_size_pretty(pg_table_size('policy_passages')) AS \"table\", pg_size_pretty(pg_relation_size('policy_passages_embedding_hnsw')) AS \"index\" FROM policy_passages");
  console.log(`D. size of ${size.rows[0].n} passages: table ${size.rows[0].table}, HNSW index ${size.rows[0].index}`);
} finally {
  await db.close();
}
