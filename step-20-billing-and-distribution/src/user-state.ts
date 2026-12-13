import { DurableObject } from "cloudflare:workers";
import { UserStateCore, type AddResult, type BeginSubmit, type Draft, type DraftChange, type RateVerdict } from "./user-state-core";

/**
 * One signed-in user's state: a draft order and a write-call counter. There is one object per
 * company-and-user pair, named by tenantObjectName(ctx) from the verified token, so every call
 * for that user reaches this same object and two calls are handled one after the other.
 *
 * State lives in the object's SQLite-backed storage, read and written through the synchronous
 * `ctx.storage.kv`. Nothing is kept in a class field, because an idle object is evicted from
 * memory and its fields are lost; the storage stays.
 */
export class UserState extends DurableObject<Env> {
  private readonly core = new UserStateCore(this.ctx.storage.kv);

  take(): RateVerdict {
    return this.core.take(Date.now());
  }

  takeRead(): RateVerdict {
    return this.core.takeRead(Date.now());
  }

  /** Uses a confirmation's single-use nonce: true once, false after. */
  useNonce(nonce: string): boolean {
    return this.core.useNonce(Date.now(), nonce);
  }

  getDraft(): Draft | null {
    return this.core.getDraft();
  }

  async updateDraft(change: DraftChange): Promise<AddResult> {
    const result = this.core.updateDraft(Date.now(), change);
    // The alarm is the clean-up: a draft nobody touches for a day is removed, with no one calling.
    if (result.ok) await this.ctx.storage.setAlarm(result.alarmAt);
    return result;
  }

  clearDraft(): "cleared" | "empty" | "submitting" {
    return this.core.clearDraft();
  }

  beginSubmit(): BeginSubmit {
    return this.core.beginSubmit(Date.now());
  }

  finishSubmit(draftId: string, saved: boolean): boolean {
    return this.core.finishSubmit(draftId, saved);
  }

  async alarm(): Promise<void> {
    const { nextAlarmAt } = this.core.onAlarm(Date.now());
    if (nextAlarmAt !== null) await this.ctx.storage.setAlarm(nextAlarmAt);
  }
}
