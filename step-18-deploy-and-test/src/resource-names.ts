export const importQueueName = "learn-mcp-step-18-order-imports";
export const importDlqName = `${importQueueName}-dlq`;
export const reportWorkflowName = "learn-mcp-step-18-sales-report";
export const eventQueueName = "learn-mcp-step-18-events";
export const eventDlqName = "learn-mcp-step-18-events-dlq";

export const queueSuffix = (env: Env): string => env.RESOURCE_SUFFIX === "-staging" || env.RESOURCE_SUFFIX === "-dev" ? env.RESOURCE_SUFFIX : "";
