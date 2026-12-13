import {hasSubscription} from "./billing";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { z } from "zod";
import { backgroundRoute } from "./background-route";
import { reportParams, type ReportParams } from "./report-contracts";
import { salesReportJob } from "./report-data";
import { runSalesReport } from "./report-run";
import { getPrincipal } from "./tenant";
import { tenantDb } from "./tenant-router";

export class GenerateSalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const params = reportParams.parse(event.payload);
    const runId = z.uuid().parse(event.instanceId);
    const { orgId } = params.tenant;
    return runSalesReport(step, async () => {
      const route = await backgroundRoute(this.env.AUTH_DB, orgId);
      if (!route) return null;
      return salesReportJob(tenantDb(this.env, route), runId, params, async (userId) => {
        if(!await hasSubscription(tenantDb(this.env,route)))return null;
        const actor = await getPrincipal(this.env.AUTH_DB, userId, orgId);
        if (actor && (actor.tier !== route.tier || actor.databaseBinding !== route.databaseBinding)) {
          throw new Error("Company routing changed during the report.");
        }
        return actor;
      });
    });
  }
}
