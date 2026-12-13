import {hasSubscription} from "./billing";
import { queueSuffix } from "./resource-names";
import { backgroundRoute } from "./background-route";
import { publishCompanyEvents } from "./events-consumer";
import { importMessageSchema } from "./import-contracts";
import { processImportBatch, recordDeadLetter } from "./import-data";
import { importDlqName, importQueueName } from "./resource-names";
import { getPrincipal, tenantKey } from "./tenant";
import { tenantDb } from "./tenant-router";

export async function consumeImports(batch: MessageBatch<unknown>, env: Env) {
  if (batch.queue !== importQueueName + queueSuffix(env) && batch.queue !== importDlqName + queueSuffix(env)) throw new Error("Unrecognized order import queue.");
  for (const message of batch.messages) {
    const parsed = importMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.warn("Discarded an invalid order import message.");
      message.ack();
      continue;
    }
    const { tenant, importId } = parsed.data;
    try {
      const route = await backgroundRoute(env.AUTH_DB, tenant.orgId);
      if (route) {
        const withCompany = tenantDb(env, route);
        if (batch.queue === importDlqName + queueSuffix(env)) await recordDeadLetter(withCompany, parsed.data);
        else await processImportBatch(withCompany, parsed.data, async () => {
          if(!await hasSubscription(withCompany))return null;
          const actor = await getPrincipal(env.AUTH_DB, tenant.userId, tenant.orgId);
          if (actor && (actor.tier !== route.tier || actor.databaseBinding !== route.databaseBinding)) {
            throw new Error("Company routing changed during import.");
          }
          return actor;
        });
        // Orders the import saved have events in the outbox. Publish them now, and leave any failure to the schedule.
        if (batch.queue !== importDlqName + queueSuffix(env)) await publishCompanyEvents(env, route);
      }
      message.ack();
    } catch {
      console.warn(tenantKey(tenant, "import", importId, tenant.requestId), "Order import message will retry.");
      message.retry();
    }
  }
}
