import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CompanySql } from "./db";
import type { Embedder } from "./embedder";
import { documentId, PolicyDocumentError, replaceDocument, splitRules } from "./policies";
import { findProducts, passageSchema, productHitSchema, searchPolicy } from "./search";
import { canAdminister, type TenantContext } from "./tenant";
import { read, recover, toolError, toolResult } from "./tool-result";

const question = z.string().trim().min(3).max(500);

export function registerSearchTools(server: McpServer, ctx: TenantContext, withCompany: CompanySql, embedder: Embedder) {
  server.registerTool("search_sales_policy", {
    description: "Search your connected company's sales policies (discounts, returns, credit terms) by meaning and return up to three matching rules with their document and line. Always cite the document and line you use. If abstained is true, tell the user the policies do not cover the question and do not guess.",
    inputSchema: z.strictObject({ question: question.describe("The question, in the user's own words.") }),
    outputSchema: z.object({
      abstained: z.boolean(), passages: z.array(passageSchema), message: z.string().optional(),
    }),
    annotations: { title: "Search sales policy", ...read },
  }, (input) => recover(async () => {
    // Embed first, so no database connection is held while the model runs.
    const [vector] = await embedder.embed([input.question]);
    const result = await withCompany((sql, orgId) => searchPolicy(sql, orgId, vector, embedder.thresholds.policy));
    return toolResult(result, result.abstained ? "No policy covers this question." : `${result.passages.length} matching policy rules.`, { untrusted: ["passages[].title", "passages[].text"] });
  }, "Could not search the policies. Try again."));

  server.registerTool("find_products", {
    description: "Find your connected company's products by meaning from their descriptions, for example 'something for keeping vaccines cold', or by a product code such as 'ridge-cooler'. Returns up to five products with the product ID to cite. An empty list means nothing is close enough.",
    inputSchema: z.strictObject({ question: question.describe("What the customer needs, in plain words.") }),
    outputSchema: z.object({ products: z.array(productHitSchema) }),
    annotations: { title: "Find products by meaning", ...read },
  }, (input) => recover(async () => {
    const [vector] = await embedder.embed([input.question]);
    const products = await withCompany((sql, orgId) => findProducts(sql, orgId, input.question, vector, embedder.thresholds.product));
    return toolResult({ products }, `${products.length} matching products.`, { untrusted: ["products[].name", "products[].description"] });
  }, "Could not search the products. Try again."));

  server.registerTool("add_policy_document", {
    description: "Add or replace one of your connected company's policy documents. Company owners and admins only. Write one rule per numbered line. The new text replaces the previous version of the same document ID, and each rule is embedded so it can be found by meaning.",
    inputSchema: z.strictObject({
      documentId: documentId.describe("A short lowercase ID such as returns-policy. Reusing an ID replaces that document."),
      title: z.string().trim().min(1).max(160),
      text: z.string().min(1).max(30_000).describe("The document: one numbered rule per line, such as '1. Returns are accepted within 30 days.'"),
    }),
    outputSchema: z.object({ documentId: z.string(), version: z.number(), passages: z.number() }),
    annotations: { title: "Add or replace a policy document", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, (input) => recover(async () => {
    if (!canAdminister(ctx)) return toolError("403 Forbidden. Only a company owner or admin can add policy documents.");
    let rules;
    try { rules = splitRules(input.text); } catch (error) {
      if (error instanceof PolicyDocumentError) return toolError(error.message);
      throw error;
    }
    const vectors = await embedder.embed(rules.map((rule) => rule.content));
    const saved = await withCompany((sql, orgId) => replaceDocument(sql, orgId, ctx.userId, input, rules, vectors));
    return toolResult({ documentId: input.documentId, ...saved }, `Saved ${saved.passages} rules as version ${saved.version}.`);
  }, "Could not save the document. Nothing was changed. Try again."));
}
