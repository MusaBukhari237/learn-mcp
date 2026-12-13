import { tenantObjectName, type TenantContext } from "./tenant";
import type { AddResult, BeginSubmit, Draft, DraftChange, RateVerdict } from "./user-state-core";

/** What the tools see of a user's object. Always the signed-in user's own: there is no way to name another. */
export interface UserStateClient {
  take(): Promise<RateVerdict>;
  /** One read call, against the read limit. */
  takeRead(): Promise<RateVerdict>;
  /** Spends a confirmation's nonce: true the first time, false after. Lives in this user's own object. */
  useNonce(nonce: string): Promise<boolean>;
  getDraft(): Promise<Draft | null>;
  updateDraft(change: DraftChange): Promise<AddResult>;
  clearDraft(): Promise<"cleared" | "empty" | "submitting">;
  beginSubmit(): Promise<BeginSubmit>;
  finishSubmit(draftId: string, saved: boolean): Promise<boolean>;
}

/** The part of a Durable Object namespace this module uses, so tests can pass a plain object. */
export interface UserStateNamespace {
  getByName(name: string): UserStateClient;
}

/**
 * The object for this user. The name comes from the verified company and user in the tenant
 * context (org:<orgId>:user:<userId>), never from tool input, so a model cannot name another
 * user's object, and two users with the same user ID in different companies get different ones.
 */
export function userStateFor(namespace: UserStateNamespace, ctx: Pick<TenantContext, "orgId" | "userId">): UserStateClient {
  return namespace.getByName(tenantObjectName(ctx));
}
