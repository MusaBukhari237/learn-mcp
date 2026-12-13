import { adminScope, writeScope } from "./scopes";
import { insufficientScopeResponse } from "./token-checks";
import { approveKey, cancelTaskRequest, createReportTask, declaresTasks, getTask, taskTool, TaskError, updateTask, type TaskDeps } from "./tasks";

// The MCP SDK (v2) has no server runtime for the Tasks extension. Its tools/call path refuses any result that is
// not a "complete" one, and it has no tasks/* handlers. So the four messages the extension adds are answered here,
// in front of the SDK, and every other request goes on to it untouched. This runs after the token and the
// membership check, so the company and user it works for are the verified ones.

const firstModernVersion = "2026-07-28";
const maxBody = 64 * 1024;
const taskMethods = new Set(["tasks/get", "tasks/update", "tasks/cancel"]);
const headerMismatch = -32020;

interface RpcRequest { jsonrpc: "2.0"; id: string | number; method: string; params?: unknown }

function isRpcRequest(value: unknown): value is RpcRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  return message.jsonrpc === "2.0" && typeof message.method === "string" && (typeof message.id === "string" || typeof message.id === "number");
}

/** Does a tasks/update answer the approval question? That is the admin act. */
function usesApproval(params: unknown) {
  const responses = (params as { inputResponses?: unknown } | null | undefined)?.inputResponses;
  return typeof responses === "object" && responses !== null && Object.hasOwn(responses, approveKey);
}

const reply = (id: string | number, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const failure = (id: string | number, code: number, message: string, status = 200) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });

/**
 * Answers tasks/get, tasks/update, tasks/cancel and a task-creating tools/call. Returns null for anything else,
 * so the caller hands the request to the MCP server.
 */
export async function handleTaskRequest(request: Request, deps: TaskDeps): Promise<Response | null> {
  if (request.method !== "POST") return null;
  // Only the 2026-07-28 revision has this extension. An older client is served by the SDK as before.
  const version = request.headers.get("mcp-protocol-version");
  if (!version || version < firstModernVersion) return null;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > maxBody) return null;

  let message: unknown;
  try {
    const text = await request.clone().text();
    if (text.length > maxBody) return null;
    message = JSON.parse(text);
  } catch {
    return null; // the SDK reports a body it cannot parse
  }
  if (!isRpcRequest(message)) return null;
  const { id, method, params } = message;

  const isTaskCall = method === "tools/call" && (params as { name?: unknown } | undefined)?.name === taskTool;
  if (!taskMethods.has(method) && !isTaskCall) return null;
  if (isTaskCall && !declaresTasks(params)) return null; // a client without the extension gets the plain tool

  // Starting, answering and cancelling a task are writes. Reading one is a read, which every token may do.
  const needed = method === "tasks/get" ? [] : [writeScope, ...(method === "tasks/update" && usesApproval(params) ? [adminScope] : [])];
  const missing = needed.filter((scope) => !deps.scopes.includes(scope));
  if (missing.length > 0) return insufficientScopeResponse(missing, deps.resourceMetadataUrl);

  // The routing headers must say what the body says, so a proxy that routes on them is never misled.
  if (request.headers.get("mcp-method") !== method) return failure(id, headerMismatch, "The Mcp-Method header does not match the request.", 400);
  if (taskMethods.has(method)) {
    const named = (params as { taskId?: unknown } | undefined)?.taskId;
    if (typeof named !== "string" || request.headers.get("mcp-name") !== named) {
      return failure(id, headerMismatch, "The Mcp-Name header must be the task ID.", 400);
    }
  }

  try {
    if (method === "tasks/get") return reply(id, await getTask(deps, params));
    if (method === "tasks/update") return reply(id, await updateTask(deps, params));
    if (method === "tasks/cancel") return reply(id, await cancelTaskRequest(deps, params));
    const denied = await deps.meter?.();
    if(denied)return failure(id,-32603,denied);
    const created = await createReportTask(deps, (params as { arguments?: unknown }).arguments);
    return reply(id, created.kind === "task" ? created.result : { resultType: "complete", ...created.result });
  } catch (error) {
    if (error instanceof TaskError) return failure(id, error.code, error.message);
    console.warn("Stockroom task request failed.");
    return failure(id, -32603, "The task request could not be completed. Try again.");
  }
}
