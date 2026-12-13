import type { McpServer } from "@modelcontextprotocol/server";
import { toolError } from "./tool-result";
import type { UserStateClient } from "./user-state-client";
import type { RateVerdict } from "./user-state-core";

/** The message a refused write returns. It says what happened, when to try again, and that trying sooner will not help. */
export function rateLimitMessage(verdict: Extract<RateVerdict, { allowed: false }>, kind: "read" | "write" = "write") {
  return `Rate limit reached: at most ${verdict.limit} ${kind} calls per ${verdict.windowSeconds} seconds for each user. `
    + `Nothing was changed. Wait ${verdict.retryAfterSeconds} seconds, then try again. Retrying sooner will be refused again.`;
}

/**
 * Puts the per-user write limit in front of every tool that changes something (a tool whose
 * annotations say readOnlyHint: false). It wraps `registerTool` once, before any tool is added, so
 * a write tool added in a later step is limited without anyone remembering to do it, and a read tool
 * is never counted. The count lives in the user's own Durable Object, so it is exact even when
 * two calls arrive at the same moment.
 */
export function limitWriteTools(server: McpServer, state: UserStateClient) {
  const register = server.registerTool.bind(server) as (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: (...args: unknown[]) => unknown) => unknown;
  // The SDK's registerTool is generic over each tool's schemas; this wrapper only passes the handler through, so it is typed loosely here.
  (server as unknown as { registerTool: typeof register }).registerTool = (name, config, handler) => {
    if (config.annotations?.readOnlyHint !== false) return register(name, config, handler);
    return register(name, config, async (...args: unknown[]) => {
      const verdict = await state.take();
      if (!verdict.allowed) return toolError(rateLimitMessage(verdict));
      return handler(...args);
    });
  };
}
