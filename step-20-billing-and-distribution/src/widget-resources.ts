import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { widgetUris } from "./contracts";
// Built by `npm run build:widgets`: one self-contained HTML file per widget, with React, its
// styles and the MCP Apps client inlined. Nothing loads from outside, so the sandbox needs no allowances.
import ordersHtml from "../widgets/dist/orders.html?raw";
import orderEntryHtml from "../widgets/dist/order-entry.html?raw";
import salesHtml from "../widgets/dist/sales.html?raw";
import taskStatusHtml from "../widgets/dist/task-status.html?raw";

import review from "../widgets/dist/review.html?raw";
import plan from "../widgets/dist/plan.html?raw";
export const widgetHtml = {
  [widgetUris.plan]: plan,
  [widgetUris.dashboard]: review,
  [widgetUris.orders]: ordersHtml,
  [widgetUris.sales]: salesHtml,
  [widgetUris.orderEntry]: orderEntryHtml,
  [widgetUris.taskStatus]: taskStatusHtml,
} as const;

const titles = {
  [widgetUris.plan]: ["Usage", "Current monthly usage and allowance."],
  [widgetUris.dashboard]: ["Monthly review", "KPIs, a daily trend and leading customers for one month."],
  [widgetUris.orders]: ["Orders table", "A sortable, paged table of your company's orders."],
  [widgetUris.sales]: ["Sales chart", "Revenue by month, customer or product, with a data table behind the chart."],
  [widgetUris.orderEntry]: ["Order form", "Enter a sales order for one of your customers."],
  [widgetUris.taskStatus]: ["Sales report status", "Progress of a sales report, then the finished report."],
} as const;

/**
 * Serves each widget as a ui:// resource with the MCP Apps MIME type. The HTML is the same for every
 * company: it holds no data, only code. The data reaches it later, in a tool result, through the host.
 */
export function registerWidgetResources(server: McpServer) {
  for (const uri of Object.values(widgetUris)) {
    const [name, description] = titles[uri];
    registerAppResource(server, name, uri, {
      description,
      _meta: {
        // No external domains: the widget calls only this server, through the host. An empty CSP says so.
        ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false },
      },
    }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: widgetHtml[uri] }],
    }));
  }
}
