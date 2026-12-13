export const importQueueName = "learn-mcp-step-20-order-imports";
export const importDlqName = `${importQueueName}-dlq`;
export const reportWorkflowName = "learn-mcp-step-20-sales-report";
export const eventQueueName = "learn-mcp-step-20-events";
export const eventDlqName = "learn-mcp-step-20-events-dlq";

export const queueSuffix = (env: Env): string => env.RESOURCE_SUFFIX === "-staging" || env.RESOURCE_SUFFIX === "-dev" ? env.RESOURCE_SUFFIX : "";
