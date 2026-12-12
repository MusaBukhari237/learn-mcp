import type { PGlite } from "@electric-sql/pglite";

// Real Postgres with pgvector in WebAssembly, every migration applied, as the owner.
export { createLocalDatabase as createDatabase } from "../../scripts/local-database";

/** Settings rows for the given companies, so cross-company writes have something to hit. */
export async function seedSettings(db: PGlite, orgIds: string[]) {
  for (const org of orgIds) {
    await db.query("INSERT INTO company_settings (org_id, updated_by) VALUES ($1, 'seed') ON CONFLICT DO NOTHING", [org]);
  }
}

/** Policy passages and product embeddings for the given demo companies, made with the deterministic embedder. */
export async function seedPolicies(db: PGlite, orgIds: Array<"demo-harbor" | "demo-ridge">) {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { parsePolicyFile, loadPolicies } = await import("../../src/policies");
  const { deterministicEmbedder } = await import("../../src/embedder");
  const { asOwner } = await import("../../scripts/local-database");
  for (const org of orgIds) {
    const documents = parsePolicyFile(await readFile(join(import.meta.dirname, "../../policies", `${org}.md`), "utf8"));
    await loadPolicies(asOwner(db), org, "seed", documents, deterministicEmbedder);
  }
}
