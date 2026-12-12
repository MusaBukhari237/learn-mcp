import { z } from "zod";
import type { Embedder } from "./embedder.ts";
import { toVector } from "./embedder.ts";
import type { Sql } from "./db.ts";

// A policy document is a short list of rules. Each rule becomes one passage: one row, one
// embedding, with the document and the rule's number (its "line") kept so an answer can cite it.

export const maxRules = 50;
export const maxRuleLength = 1000;

export const documentId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use lowercase letters, digits and hyphens, for example returns-policy.");

export interface Rule { line: number; content: string }

/** Splits a document into rules: numbered items ("1." or "1)"), bullet items, or else blank-line paragraphs. */
export function splitRules(text: string): Rule[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const marker = /^\s*(?:\d+[.)]|[-*•])\s+(.*)$/;
  const items: string[] = [];
  if (lines.some((line) => marker.test(line))) {
    for (const line of lines) {
      const start = marker.exec(line);
      if (start) items.push(start[1]);
      else if (line.trim() && items.length > 0 && !/^#/.test(line.trim())) items[items.length - 1] += ` ${line.trim()}`;
    }
  } else {
    items.push(...text.split(/\n\s*\n/).map((paragraph) => paragraph.replace(/\s+/g, " ")));
  }
  const rules = items.map((item) => item.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (rules.length === 0) throw new PolicyDocumentError("The document has no rules. Write one rule per numbered line.");
  if (rules.length > maxRules) throw new PolicyDocumentError(`A document can have at most ${maxRules} rules; this one has ${rules.length}. Split it into two documents.`);
  const long = rules.findIndex((rule) => rule.length > maxRuleLength);
  if (long >= 0) throw new PolicyDocumentError(`Rule ${long + 1} is longer than ${maxRuleLength} characters. Split it into shorter rules.`);
  return rules.map((content, index) => ({ line: index + 1, content }));
}

export class PolicyDocumentError extends Error {}

export interface PolicyDocument { documentId: string; title: string; rules: Rule[] }

function slug(title: string) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
}

/** A file of several documents, each starting with a "# Title" heading. */
export function parsePolicyFile(markdown: string): PolicyDocument[] {
  const sections = markdown.split(/^# /m).map((section) => section.trim()).filter(Boolean);
  return sections.map((section) => {
    const [title, ...body] = section.split("\n");
    return { documentId: documentId.parse(slug(title)), title: title.trim(), rules: splitRules(body.join("\n")) };
  });
}

/**
 * Replaces one document for one company: the previous version's passages are deleted and the new
 * ones inserted, all in the caller's transaction. Embeddings are computed before, not inside it.
 */
export async function replaceDocument(
  sql: Sql, orgId: string, userId: string, document: { documentId: string; title: string }, rules: Rule[], vectors: number[][],
) {
  if (vectors.length !== rules.length) throw new Error("There must be one embedding per rule.");
  const { rows } = await sql.query<{ version: number }>(`
    INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, $4)
    ON CONFLICT (org_id, document_id) DO UPDATE SET title = excluded.title, updated_by = excluded.updated_by,
      version = policy_documents.version + 1, updated_at = now()
    WHERE policy_documents.org_id = $1
    RETURNING version
  `, [orgId, document.documentId, document.title, userId]);
  await sql.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, document.documentId]);
  await sql.query(`
    INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
    SELECT $1, $2, p.line, p.content, p.embedding::vector
    FROM jsonb_to_recordset($3::jsonb) AS p(line integer, content text, embedding text)
  `, [orgId, document.documentId, JSON.stringify(rules.map((rule, index) => ({ ...rule, embedding: toVector(vectors[index]) })))]);
  return { version: rows[0].version, passages: rules.length };
}

/** Product descriptions are written in a migration. This stores their embeddings for one company. */
export async function embedProducts(sql: Sql, orgId: string, embedder: Embedder) {
  const { rows } = await sql.query<{ product_id: string; description: string }>(
    "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id", [orgId]);
  if (rows.length === 0) return 0;
  const vectors = await embedder.embed(rows.map((row) => row.description));
  await sql.query(`
    UPDATE products SET description_embedding = v.embedding::vector
    FROM jsonb_to_recordset($2::jsonb) AS v(product_id text, embedding text)
    WHERE products.org_id = $1 AND products.product_id = v.product_id
  `, [orgId, JSON.stringify(rows.map((row, index) => ({ product_id: row.product_id, embedding: toVector(vectors[index]) })))]);
  return rows.length;
}

/** Loads a policy file for one company: embeds every rule, then writes each document. Used by npm run embed and the tests. */
export async function loadPolicies(
  transaction: <T>(orgId: string, fn: (sql: Sql) => Promise<T>) => Promise<T>,
  orgId: string, userId: string, documents: PolicyDocument[], embedder: Embedder,
) {
  const embedded = await Promise.all(documents.map(async (document) => ({
    document, vectors: await embedder.embed(document.rules.map((rule) => rule.content)),
  })));
  let passages = 0;
  await transaction(orgId, async (sql) => {
    for (const { document, vectors } of embedded) {
      passages += (await replaceDocument(sql, orgId, userId, document, document.rules, vectors)).passages;
    }
  });
  const products = await transaction(orgId, (sql) => embedProducts(sql, orgId, embedder));
  return { documents: documents.length, passages, products };
}
