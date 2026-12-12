import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { reportStepNames } from "../src/report-run";

it("retries a failed step on the real Workflow binding and safely stops an orphaned run", async () => {
  const id = crypto.randomUUID();
  await using inspection = await introspectWorkflowInstance(env.SALES_REPORT, id);
  await inspection.modify(async (modify) => {
    await modify.mockStepError({ name: reportStepNames.begin }, new Error("Temporary test failure"), 1);
    await modify.disableRetryDelays();
  });
  await env.SALES_REPORT.create({ id, params: {
    tenant: { orgId: "missing-company", userId: "missing-user", requestId: crypto.randomUUID() }, from: "2026-01", to: "2026-12",
  } });
  await inspection.waitForStatus("complete");
  expect(await inspection.getOutput()).toEqual({ result: "stopped" });
});
