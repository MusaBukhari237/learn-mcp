import { z } from "zod";
import type { Sql } from "./db.ts";
import { toVector } from "./embedder.ts";

// Search by meaning. Cosine distance (<=>) is 0 for the same direction and 2 for opposite ones, so
// similarity = 1 - distance. Below the threshold the search abstains instead of guessing.

export const passageSchema = z.object({
  document: z.string(), title: z.string(), line: z.number(), text: z.string(), similarity: z.number(),
});
export type Passage = z.infer<typeof passageSchema>;

// With many companies in one table, an approximate index finds its nearest neighbours across everyone and
// the company filter is applied after, which can leave fewer than the limit. Iterative scans (pgvector 0.8+)
// keep scanning until the filter has produced enough rows. Set for this transaction only.
const iterativeScan = "SELECT set_config('hnsw.iterative_scan', 'strict_order', true)";

export const abstainMessage = "No policy passage is close enough to this question. Tell the user the company's policies do not cover it, and do not guess an answer.";

export async function searchPolicy(sql: Sql, orgId: string, vector: number[], threshold: number, limit = 3) {
  await sql.query(iterativeScan);
  const { rows } = await sql.query<{ document: string; title: string; line: number; text: string; similarity: number }>(`
    SELECT p.document_id AS document, d.title, p.line, p.content AS text,
      (1 - (p.embedding <=> $2::vector))::float8 AS similarity
    FROM policy_passages p
    JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
    WHERE p.org_id = $1
    ORDER BY p.embedding <=> $2::vector, p.document_id, p.line
    LIMIT $3
  `, [orgId, toVector(vector), limit]);
  const passages = rows.filter((row) => row.similarity >= threshold)
    .map((row) => ({ ...row, similarity: Math.round(row.similarity * 1000) / 1000 }));
  return passages.length > 0
    ? { abstained: false as const, passages }
    : { abstained: true as const, passages: [] as Passage[], message: abstainMessage };
}

export const productHitSchema = z.object({
  productId: z.string(), name: z.string(), description: z.string(),
  /** Cosine similarity, or null when the product matched on its code or words only. */
  similarity: z.number().nullable(),
  matchedBy: z.enum(["words", "meaning", "both"]),
});
export type ProductHit = z.infer<typeof productHitSchema>;

export async function searchProducts(sql: Sql, orgId: string, vector: number[], threshold: number, limit = 5) {
  await sql.query(iterativeScan);
  const { rows } = await sql.query<{ productId: string; name: string; description: string; similarity: number }>(`
    SELECT product_id AS "productId", name, description,
      (1 - (description_embedding <=> $2::vector))::float8 AS similarity
    FROM products
    WHERE org_id = $1 AND description_embedding IS NOT NULL
    ORDER BY description_embedding <=> $2::vector, product_id
    LIMIT $3
  `, [orgId, toVector(vector), limit]);
  return rows.filter((row) => row.similarity >= threshold)
    .map((row) => ({ ...row, similarity: Math.round(row.similarity * 1000) / 1000 }));
}

/** Search by words: every word of the question must appear in the product code, name or description. */
export async function searchProductsByWords(sql: Sql, orgId: string, question: string, limit = 5) {
  const words = question.toLowerCase().match(/[a-z0-9-]+/g) ?? [];
  if (words.length === 0) return [];
  const { rows } = await sql.query<{ productId: string; name: string; description: string }>(`
    SELECT product_id AS "productId", name, coalesce(description, name) AS description FROM products
    WHERE org_id = $1 AND NOT EXISTS (
      SELECT 1 FROM unnest($2::text[]) AS w
      WHERE position(w IN lower(product_id || ' ' || name || ' ' || coalesce(description, ''))) = 0)
    ORDER BY product_id LIMIT $3
  `, [orgId, words, limit]);
  return rows;
}

/**
 * Hybrid product search. Meaning finds "something for keeping vaccines cold"; words find a product code such
 * as "ridge-cooler", which an embedding model handles poorly. Word matches come first, then the rest by meaning.
 * Added because evals/product-codes.json showed words finding codes that meaning missed (see NOTES.md).
 */
export async function findProducts(sql: Sql, orgId: string, question: string, vector: number[], threshold: number, limit = 5): Promise<ProductHit[]> {
  const byMeaning = await searchProducts(sql, orgId, vector, threshold, limit);
  const byWords = await searchProductsByWords(sql, orgId, question, limit);
  const meaningIds = new Set(byMeaning.map((hit) => hit.productId));
  const wordIds = new Set(byWords.map((hit) => hit.productId));
  const merged: ProductHit[] = [
    ...byWords.map((hit) => ({ ...hit, similarity: byMeaning.find((other) => other.productId === hit.productId)?.similarity ?? null,
      matchedBy: meaningIds.has(hit.productId) ? "both" as const : "words" as const })),
    ...byMeaning.filter((hit) => !wordIds.has(hit.productId)).map((hit) => ({ ...hit, matchedBy: "meaning" as const })),
  ];
  return merged.slice(0, limit);
}
