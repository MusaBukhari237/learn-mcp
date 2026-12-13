import { requireScopes, type McpServer } from "@modelcontextprotocol/server";
import { classify, type AuditSink } from "./audit";
import { accessOf, scopesNeeded } from "./scopes";
import { toolError } from "./tool-result";
import type { UserStateClient } from "./user-state-client";
import { rateLimitMessage } from "./write-limit";

// One place that every tool passes through, so a rule cannot be forgotten for a tool added later:
//   access    every tool has a level in scopes.ts (read, write, admin). A tool without one cannot be registered, and a
//             tool's level must agree with its annotations (a read tool is annotated read-only, a write tool is not;
//             an admin tool may be either).
//   scopes    the token must carry the scopes of that level, or the call is refused with a 403 that names them
//   limits    a read-only tool counts against the user's read limit (the others are counted by the write limit, step 11)
//   audit     one row for every call: who, which tool, the outcome, how long. Never the arguments.

type Handler = (...args: unknown[]) => unknown;
interface Config { annotations?: { readOnlyHint?: boolean }; scopeChallenge?: unknown }
type Registrar = (name: string, config: Config, handler: Handler) => unknown;

interface GuardDeps {
  meter?: (name:string)=>Promise<string|null>;
  state: Pick<UserStateClient, "takeRead">;
  audit: AuditSink;
  now?: () => number;
}

export function guardTools(server: McpServer, { meter, state, audit, now = Date.now }: GuardDeps) {
  const register = server.registerTool.bind(server) as unknown as Registrar;

  (server as unknown as { registerTool: Registrar }).registerTool = (name, config, handler) => {
    const access = accessOf(name);
    if (!access) throw new Error(`Tool ${name} has no access level. Add it to toolAccess in scopes.ts before registering it.`);
    const readOnly = config.annotations?.readOnlyHint !== false;
    if ((access === "read" && !readOnly) || (access === "write" && readOnly)) {
      throw new Error(`Tool ${name} is "${access}" in scopes.ts but its annotations say readOnlyHint: ${readOnly}.`);
    }
    const guarded: Config = { ...config, scopeChallenge: requireScopes(...scopesNeeded(access)) };

    return register(name, guarded, async (...args: unknown[]) => {
      const started = now();
      let result: unknown;
      let threw = false;
      try {
        const denied=await meter?.(name);
        if(denied)return result=toolError(denied);
        if (readOnly) {
          const verdict = await state.takeRead();
          if (!verdict.allowed) result = toolError(rateLimitMessage(verdict, "read"));
        }
        result ??= await handler(...args);
        return result;
      } catch (error) {
        threw = true;
        throw error;
      } finally {
        const { outcome, errorType } = threw ? { outcome: "error" as const, errorType: "exception" } : classify(result);
        await audit({ tool: name, outcome, errorType, durationMs: now() - started });
      }
    });
  };
}
