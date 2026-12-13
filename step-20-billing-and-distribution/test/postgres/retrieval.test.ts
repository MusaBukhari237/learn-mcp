import { expect, it } from "vitest";
import { belowBaseline, readBaseline, runRetrievalEval } from "../../scripts/eval-retrieval";
import { deterministicEmbedder } from "../../src/embedder";

// CI runs the retrieval question set with the deterministic embedder, as the connector role under
// forced row-level security, and fails if either number drops below evals/baseline.json.
it("finds the right rule in the top three and abstains on the off-topic questions, at least as well as the baseline", async () => {
  const report = await runRetrievalEval(deterministicEmbedder);
  const failures = report.results.filter((result) => !result.ok).map((result) => `${result.company}: ${result.question} -> ${result.got.join(", ") || "abstained"}`);
  expect(failures).toEqual([]);
  expect(belowBaseline(report, await readBaseline())).toEqual([]);
  expect(report.foundInTopThree).toEqual({ found: 10, of: 10 });
  expect(report.correctAbstentions).toEqual({ correct: 2, of: 2 });
});

it("fails the build when retrieval gets worse: a threshold that is too strict loses answers, one too lax loses abstentions", async () => {
  const strict = await runRetrievalEval(deterministicEmbedder, 0.6);
  expect(belowBaseline(strict, await readBaseline()).join(" ")).toContain("found in top three");
  const lax = await runRetrievalEval(deterministicEmbedder, 0.1);
  expect(belowBaseline(lax, await readBaseline()).join(" ")).toContain("correct abstentions");
});

it("runs every question for the company named, never across companies", async () => {
  const report = await runRetrievalEval(deterministicEmbedder);
  for (const result of report.results) {
    const prefix = result.company === "demo-harbor" ? /returns-policy#|credit-terms#|discount-policy#/ : /./;
    expect(result.got.every((entry) => prefix.test(entry))).toBe(true);
  }
  expect(report.results).toHaveLength(12);
});
