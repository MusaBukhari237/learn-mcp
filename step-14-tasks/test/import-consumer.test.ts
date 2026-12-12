import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import worker from "../src/index";
import { importDlqName, importQueueName } from "../src/resource-names";

it.each([importQueueName, importDlqName])("acknowledges invalid and orphaned messages on %s", async (queue) => {
  const tenant = { orgId: "missing-company", userId: "missing-user", requestId: crypto.randomUUID() };
  const batch = createMessageBatch(queue, [
    { id: "invalid", attempts: 1, timestamp: Date.now(), body: { importId: "invalid" } },
    { id: "orphan", attempts: 1, timestamp: Date.now(), body: { tenant, importId: crypto.randomUUID(), firstRow: 1 } },
  ]);
  await worker.queue(batch, env);
  expect(await getQueueResult(batch, createExecutionContext())).toMatchObject({
    explicitAcks: ["invalid", "orphan"], retryMessages: [],
  });
});
