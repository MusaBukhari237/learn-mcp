import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { deterministicEmbedder } from "../src/embedder.ts";
import { loadPolicies, parsePolicyFile } from "../src/policies.ts";
import { findProducts, searchProducts, searchProductsByWords } from "../src/search.ts";
import { chooseEmbedder } from "./embedder-choice.ts";
import { asConnector, asOwner, createLocalDatabase } from "./local-database.ts";

// Search by words beside search by meaning, on questions that name a product code (evals/product-codes.json).
// The question set decides whether hybrid search is worth adding. Add --real to use bge-m3.
const root = join(import.meta.dirname, "..");
const set = z.object({ questions: z.array(z.object({ company: z.enum(["demo-harbor", "demo-ridge"]), question: z.string(), expected: z.string() })) })
  .parse(JSON.parse(await readFile(join(root, "evals", "product-codes.json"), "utf8")));
const embedder = process.argv.includes("--real") ? chooseEmbedder(false) : deterministicEmbedder;
const db = await createLocalDatabase();
try {
  for (const company of ["demo-harbor", "demo-ridge"]) {
    const documents = parsePolicyFile(await readFile(join(root, "policies", `${company}.md`), "utf8"));
    await loadPolicies(asOwner(db), company, "compare", documents, embedder);
  }
  const run = asConnector(db);
  let words = 0, meaning = 0, hybrid = 0;
  for (const { company, question, expected } of set.questions) {
    const [vector] = await embedder.embed([question]);
    const byMeaning = (await run(company, (sql) => searchProducts(sql, company, vector, embedder.thresholds.product))).map((hit) => hit.productId);
    const byWords = (await run(company, (sql) => searchProductsByWords(sql, company, question))).map((hit) => hit.productId);
    const both = (await run(company, (sql) => findProducts(sql, company, question, vector, embedder.thresholds.product))).map((hit) => hit.productId);
    words += byWords[0] === expected ? 1 : 0;
    meaning += byMeaning[0] === expected ? 1 : 0;
    hybrid += both[0] === expected ? 1 : 0;
    console.log(`${question.padEnd(18)} expected ${expected.padEnd(14)} words: ${byWords[0] ?? "nothing"}   meaning: ${(byMeaning[0] ?? "nothing").padEnd(14)} hybrid: ${both[0] ?? "nothing"}`);
  }
  console.log(`\ntop result right: words ${words} of ${set.questions.length}, meaning ${meaning} of ${set.questions.length}, hybrid ${hybrid} of ${set.questions.length} (${embedder.name})`);
} finally {
  await db.close();
}
