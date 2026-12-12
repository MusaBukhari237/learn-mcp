import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { deterministicEmbedder, type Embedder } from "../src/embedder.ts";
import { loadPolicies, parsePolicyFile } from "../src/policies.ts";
import { searchPolicy } from "../src/search.ts";
import { chooseEmbedder } from "./embedder-choice.ts";
import { asConnector, asOwner, createLocalDatabase } from "./local-database.ts";

// The retrieval question set: twelve questions, six per company. Reports how many of the answerable
// ones find the expected document and line in the top three, and how many off-topic ones abstain.
// CI runs it with the deterministic embedder and fails if either number drops below evals/baseline.json.
// `npm run eval:retrieval:real` runs the same questions with bge-m3 (needs WORKERS_AI_* in .env).

const root = join(import.meta.dirname, "..");
const questionSet = z.object({ questions: z.array(z.object({
  company: z.enum(["demo-harbor", "demo-ridge"]),
  question: z.string(),
  expected: z.union([z.literal("abstain"), z.object({ document: z.string(), line: z.number() })]),
})) });
const baselineSchema = z.object({
  foundInTopThree: z.object({ found: z.number(), of: z.number() }),
  correctAbstentions: z.object({ correct: z.number(), of: z.number() }),
});

export async function runRetrievalEval(embedder: Embedder, threshold = embedder.thresholds.policy) {
  const { questions } = questionSet.parse(JSON.parse(await readFile(join(root, "evals", "retrieval.json"), "utf8")));
  const db = await createLocalDatabase();
  try {
    for (const company of ["demo-harbor", "demo-ridge"]) {
      const documents = parsePolicyFile(await readFile(join(root, "policies", `${company}.md`), "utf8"));
      await loadPolicies(asOwner(db), company, "eval", documents, embedder);
    }
    const search = asConnector(db);
    const results = [];
    for (const item of questions) {
      const [vector] = await embedder.embed([item.question]);
      const answer = await search(item.company, (sql) => searchPolicy(sql, item.company, vector, threshold));
      const { expected } = item;
      const ok = expected === "abstain"
        ? answer.abstained
        : answer.passages.some((passage) => passage.document === expected.document && passage.line === expected.line);
      results.push({
        company: item.company, question: item.question, expected: item.expected, ok,
        got: answer.passages.map((passage) => `${passage.document}#${passage.line} (${passage.similarity})`),
      });
    }
    const answerable = results.filter((result) => result.expected !== "abstain");
    const offTopic = results.filter((result) => result.expected === "abstain");
    return {
      embedder: embedder.name, threshold, results,
      foundInTopThree: { found: answerable.filter((result) => result.ok).length, of: answerable.length },
      correctAbstentions: { correct: offTopic.filter((result) => result.ok).length, of: offTopic.length },
    };
  } finally {
    await db.close();
  }
}

export async function readBaseline() {
  return baselineSchema.parse(JSON.parse(await readFile(join(root, "evals", "baseline.json"), "utf8")));
}

export function belowBaseline(report: Awaited<ReturnType<typeof runRetrievalEval>>, baseline: z.infer<typeof baselineSchema>) {
  const problems: string[] = [];
  if (report.foundInTopThree.found < baseline.foundInTopThree.found) problems.push(`found in top three: ${report.foundInTopThree.found} of ${report.foundInTopThree.of}, baseline ${baseline.foundInTopThree.found}`);
  if (report.correctAbstentions.correct < baseline.correctAbstentions.correct) problems.push(`correct abstentions: ${report.correctAbstentions.correct} of ${report.correctAbstentions.of}, baseline ${baseline.correctAbstentions.correct}`);
  return problems;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const real = process.argv.includes("--real");
  const thresholdFlag = process.argv.indexOf("--threshold");
  const embedder = real ? chooseEmbedder(false) : deterministicEmbedder;
  const threshold = thresholdFlag >= 0 ? Number(process.argv[thresholdFlag + 1]) : embedder.thresholds.policy;
  const report = await runRetrievalEval(embedder, threshold);
  for (const result of report.results) console.log(`${result.ok ? "ok  " : "FAIL"} [${result.company}] ${result.question}\n       got: ${result.got.join(", ") || "abstained"}`);
  console.log(`\nembedder ${report.embedder}, threshold ${report.threshold}`);
  console.log(`found in top three: ${report.foundInTopThree.found} of ${report.foundInTopThree.of}`);
  console.log(`correct abstentions: ${report.correctAbstentions.correct} of ${report.correctAbstentions.of}`);
  const problems = belowBaseline(report, await readBaseline());
  if (problems.length > 0) {
    console.error(`\nBelow the baseline in evals/baseline.json:\n  ${problems.join("\n  ")}`);
    process.exitCode = 1;
  }
}
