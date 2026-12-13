import {
  acceptedContent, CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, inputRequired, inputResponse,
  type ClientCapabilities, type McpServer, type RequestStateCodec, type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { canAdminister, type TenantContext } from "./tenant";
import { toolError } from "./tool-result";
import type { UserStateClient } from "./user-state-client";

// Confirmations for destructive and irreversible tools, the stateless way (MCP multi round-trip requests).
//
//   1. The model calls the tool. The server does nothing yet. It answers `input_required`: an elicitation form that
//      says exactly what will happen and asks the person to type a word, plus a `requestState` sealed with HMAC.
//   2. The client shows the form, the person answers, and the client calls the tool again with the answer and the
//      same `requestState`. The server checks the seal, the answer and the single-use nonce, and only then acts.
//
// A client without elicitation gets the same protection in two plain calls: the first returns a summary and a
// sealed token, the second must send that token back. Either way nothing is kept in memory, and the seal binds:
//   company, user       the person who was asked is the only person who can answer
//   tool, arguments     a confirmation for one customer or one document cannot be reused for another
//   expiry              the codec's own, five minutes
//   a single-use nonce  spent in the user's Durable Object, so the same confirmation never runs twice

export const confirmationTtlSeconds = 300;
const minKeyBytes = 32;

interface Claims {
  v: 1;
  mode: "elicit" | "token";
  tool: string;
  /** SHA-256 of the arguments the person was shown. */
  args: string;
  org: string;
  user: string;
  nonce: string;
}

export interface ConfirmationPolicy {
  /** One sentence for the person: what exactly will happen. It is built from the arguments, never from stored text. */
  summary(args: Record<string, unknown>): string;
  /** The word the person types to confirm. */
  word(args: Record<string, unknown>): string;
  /**
   * True when only an owner or admin may do this. A caller without the role is not asked to confirm something they
   * cannot do: the tool itself answers with its own 403, as it always did.
   */
  admin?: true;
}

const text = (value: unknown) => (typeof value === "string" ? value : String(value));

/** The tools that cannot run without the person's confirmation, and what they are asked. */
export const confirmations: Record<string, ConfirmationPolicy> = {
  remove_member: {
    summary: (args) => `Remove ${text(args.email)} from your company. They lose access on their next call, and their work in progress is stopped.`,
    word: (args) => text(args.email),
    admin: true,
  },
  clear_draft: {
    summary: () => "Throw away your draft order. Orders that were already submitted are not touched.",
    word: () => "CLEAR",
  },
  add_policy_document: {
    summary: (args) => `Replace the policy document "${text(args.documentId)}" with ${text(args.text).length} new characters of rules. The previous version stops being searchable.`,
    word: (args) => text(args.documentId),
    admin: true,
  },
  bulk_import_orders: {
    summary: (args) => `Import orders from a CSV of ${text(args.csv).length} characters. Every valid row becomes a real order, and an order cannot be undone here.`,
    word: () => "IMPORT",
    admin: true,
  },
  approve_report: {
    summary: (args) => `Approve report ${text(args.runId)} for publication. Once published, the report is final.`,
    word: () => "APPROVE",
    admin: true,
  },
};

export const confirmationTokenField = z.string().min(20).max(2_000).optional()
  .describe("Only for clients that cannot show a confirmation form. Leave it out the first time. The first call returns a summary and a token. After the user agrees, call again with the same arguments and that token.");

const encoder = new TextEncoder();

/** The same arguments always give the same text, whatever order the keys arrived in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export async function argumentsDigest(args: Record<string, unknown>) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(canonical(args)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function keyIsUsable(secret: string | undefined): secret is string {
  return typeof secret === "string" && encoder.encode(secret).length >= minKeyBytes && !secret.startsWith("replace-me");
}

/**
 * The codec that seals and checks the state. The binding is the company, the user and the method, so a state
 * minted for one person fails for another before our own checks even run. Our checks then repeat the binding
 * and add the tool, the arguments and the nonce, which the codec's one binding string cannot carry apart.
 */
export function confirmationCodec(secret: string | undefined, ctx: Pick<TenantContext, "orgId" | "userId">): RequestStateCodec<Claims> | null {
  if (!keyIsUsable(secret)) return null;
  return createRequestStateCodec<Claims>({
    key: secret,
    ttlSeconds: confirmationTtlSeconds,
    bind: (context) => `${ctx.orgId}\u0000${ctx.userId}\u0000${context.mcpReq.method}`,
  });
}

/** Does the client say it can show a form? Read from this request's capabilities (2026-07-28) or from the handshake (older clients). */
export function clientCanElicit(server: McpServer, context: ServerContext) {
  const modern = (context.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  const capabilities = modern ?? server.server.getClientCapabilities();
  const elicitation = capabilities?.elicitation;
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
}

export const confirmationNeededMarker = "stockroom/confirmation";

interface ConfirmDeps {
  costly?: boolean;
  ctx: TenantContext;
  /** The HMAC key, a Worker secret. Never in the code, never in a log. */
  secret: string | undefined;
  state: Pick<UserStateClient, "useNonce">;
}

type Handler = (...args: unknown[]) => unknown;
type Registrar = (name: string, config: { inputSchema?: z.ZodType }, handler: Handler) => unknown;

function refuse(message: string) {
  return toolError(`${message} Nothing was changed.`);
}

/**
 * Puts the confirmation in front of every tool listed in `confirmations`. It wraps `registerTool`, like the
 * write limit does, so a tool added to the list is protected without anyone editing its handler.
 */
export function confirmTools(server: McpServer, deps: ConfirmDeps) {
  const register = server.registerTool.bind(server) as unknown as Registrar;
  const codec = confirmationCodec(deps.secret, deps.ctx);

  (server as unknown as { registerTool: Registrar }).registerTool = (name, config, handler) => {
    const annual=deps.costly && (name==="start_sales_report"||name==="generate_sales_report");
    const policy: ConfirmationPolicy|undefined = annual ? {
      word:()=>"REPORT",summary:()=>"Start the sales report. Each request, including this confirmation, uses one monthly call."
    } : Object.hasOwn(confirmations, name) ? confirmations[name]! : undefined;
    if (!policy) return register(name, config, handler);
    const input = config.inputSchema as z.ZodObject | undefined;
    if (!input) throw new Error(`The confirmed tool ${name} must have an input schema.`);
    const widened = input.safeExtend({ confirmationToken: confirmationTokenField });

    return register(name, { ...config, inputSchema: widened }, async (...args: unknown[]) => {
      const context = args.at(-1) as ServerContext;
      const { confirmationToken, ...given } = args[0] as Record<string, unknown> & { confirmationToken?: string };
      const rest = args.slice(1);
      if (policy.admin && !canAdminister(deps.ctx)) return (handler as Handler)(given, ...rest);
      if (!codec) return refuse("Confirmations are not set up on this server, so this action is not available.");

      const digest = await argumentsDigest(given);
      const word = policy.word(given);
      const claims: Claims = {
        v: 1, mode: "elicit", tool: name, args: digest, org: deps.ctx.orgId, user: deps.ctx.userId, nonce: crypto.randomUUID(),
      };

      // The answer comes back in one of two shapes: a sealed token in the arguments, or the sealed state of a form.
      let proven: Claims | undefined;
      if (confirmationToken !== undefined) {
        try { proven = await codec.verify(confirmationToken, context); } catch (error) {
          return refuse(error instanceof Error && error.message === "expired"
            ? "That confirmation expired. Call the tool again to get a new one."
            : "That confirmation is not valid for this request. Call the tool again to get a new one.");
        }
        if (proven.mode !== "token") return refuse("That confirmation is not valid for this request.");
      } else {
        const state = context.mcpReq.requestState<Claims>();
        if (state !== undefined) {
          proven = state;
          if (proven.mode !== "elicit") return refuse("That confirmation is not valid for this request.");
          const answer = inputResponse(context.mcpReq.inputResponses, "confirm");
          if (answer.kind === "elicit" && answer.action !== "accept") return cancelled();
          const typed = acceptedContent(context.mcpReq.inputResponses, "confirm", z.object({ confirmation: z.string().max(500) }));
          if (!typed || typed.confirmation.trim().toLowerCase() !== word.trim().toLowerCase()) {
            return refuse(`The confirmation did not match. To go ahead, call the tool again and type ${word} exactly.`);
          }
        }
      }

      if (proven) {
        // The checks that the one binding string cannot carry, and the binding again as a second guard.
        if (proven.v !== 1 || proven.tool !== name || proven.args !== digest || proven.org !== deps.ctx.orgId || proven.user !== deps.ctx.userId) {
          return refuse("That confirmation was given for something else.");
        }
        if (!await deps.state.useNonce(proven.nonce)) return refuse("That confirmation was already used. Call the tool again to get a new one.");
        return (handler as Handler)(given, ...rest);
      }

      // First call: do nothing, ask.
      const summary = policy.summary(given);
      if (clientCanElicit(server, context)) {
        return inputRequired({
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `${summary}\n\nTo confirm, type ${word}.`,
              requestedSchema: {
                type: "object",
                properties: { confirmation: { type: "string", title: `Type ${word} to confirm`, maxLength: 200 } },
                required: ["confirmation"],
              },
            }),
          },
          requestState: await codec.mint({ ...claims, mode: "elicit" }, context),
        });
      }
      const token = await codec.mint({ ...claims, mode: "token" }, context);
      return {
        isError: true as const,
        _meta: { [confirmationNeededMarker]: "required" },
        content: [{
          type: "text" as const,
          text: `Confirmation needed before anything changes. ${summary} `
            + `Show the user this and ask whether to go ahead. Only if they clearly say yes, call ${name} again with exactly the same arguments and `
            + `confirmationToken set to the token below. The token works once, for these arguments only, and expires in ${confirmationTtlSeconds / 60} minutes. `
            + `If the user says no, do nothing.\nconfirmationToken: ${token}`,
        }],
      };
    });
  };
}


/** The person said no. It is an error result only because a tool with an output schema must return data on success. */
function cancelled() {
  return {
    isError: true as const,
    _meta: { [confirmationNeededMarker]: "declined" },
    content: [{ type: "text" as const, text: "Cancelled: you decided not to go ahead. Nothing was changed." }],
  };
}
