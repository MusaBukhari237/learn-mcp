import { z } from "zod";

// The logic of one user's state: a draft order and a rate limit. It is plain code over a small
// synchronous key-value interface, so the Durable Object (src/user-state.ts) and the unit tests
// run exactly the same rules. Synchronous on purpose: with no `await` between a read and the
// write that depends on it, no other call can slip in between, which is what makes the count exact.

export const writeLimit = { calls: 20, windowMs: 60_000 } as const;
/** Reads are cheaper, so the limit is higher, but it exists: a loop of searches costs embeddings and database time. */
export const readLimit = { calls: 120, windowMs: 60_000 } as const;
/** A confirmation is single-use. Its nonce is remembered this long, which is as long as the confirmation itself lives. */
export const nonceKeepMs = 6 * 60_000;
const maxNonces = 100;
/** A draft nobody has touched for this long is thrown away by the object's alarm. */
export const draftIdleMs = 24 * 60 * 60 * 1000;
export const maxDraftLines = 25;
export const maxLineQuantity = 10_000;

/** The slice of Durable Object storage the core needs. `ctx.storage.kv` has this shape. */
export interface SyncKv {
  get<T = unknown>(key: string): T | undefined;
  put(key: string, value: unknown): void;
  delete(key: string): boolean | void;
}

export const draftLine = z.object({ productId: z.string(), quantity: z.number().int().min(1).max(maxLineQuantity) });
export type DraftLine = z.infer<typeof draftLine>;

export const draftSchema = z.object({
  /** Identifies this draft. It becomes the new order's ID, so submitting twice can never create two orders. */
  draftId: z.uuid(),
  customerId: z.string().nullable(),
  orderedOn: z.string().nullable(),
  items: z.array(draftLine).max(maxDraftLines),
  createdAt: z.number(),
  updatedAt: z.number(),
  submitting: z.boolean().optional(),
});
export type Draft = z.infer<typeof draftSchema>;

export interface DraftChange {
  customerId?: string | undefined;
  orderedOn?: string | undefined;
  /** Added to the draft. A product already in the draft has its quantity increased. */
  add?: DraftLine[] | undefined;
}

export type RateVerdict =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfterSeconds: number; limit: number; windowSeconds: number };

export type AddResult =
  | { ok: true; draft: Draft; alarmAt: number }
  | { ok: false; reason: "too_many_lines" | "quantity_too_large" | "submitting" };

export type BeginSubmit =
  | { status: "empty" | "incomplete" }
  | { status: "ready"; draft: Draft };

const draftKey = "draft";
const rateKey = "rate";
const readRateKey = "rate:read";
const nonceKey = "nonces";

export class UserStateCore {
  constructor(private readonly kv: SyncKv) {}

  /**
   * Counts one write call, or refuses it. A sliding window: the call is allowed when fewer than
   * `calls` calls happened in the last `windowMs`. A refused call is not counted, and the answer says
   * how long until the oldest counted call leaves the window.
   */
  take(now: number): RateVerdict {
    return this.slide(rateKey, writeLimit, now);
  }

  /** Counts one read call against its own, higher limit. Writes and reads are counted apart. */
  takeRead(now: number): RateVerdict {
    return this.slide(readRateKey, readLimit, now);
  }

  private slide(key: string, limit: { calls: number; windowMs: number }, now: number): RateVerdict {
    const recent = (this.kv.get<number[]>(key) ?? []).filter((at) => at > now - limit.windowMs);
    if (recent.length >= limit.calls) {
      this.kv.put(key, recent);
      const waitMs = recent[0]! + limit.windowMs - now;
      return {
        allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
        limit: limit.calls, windowSeconds: limit.windowMs / 1000,
      };
    }
    recent.push(now);
    this.kv.put(key, recent);
    return { allowed: true, remaining: limit.calls - recent.length };
  }

  /**
   * Uses a confirmation's nonce. True the first time, false every time after, so a confirmation that was
   * already used (a replay, a double click, a retry after a lost answer) cannot run its action twice.
   * Synchronous, like everything here, so two calls at the same moment cannot both win.
   */
  useNonce(now: number, nonce: string): boolean {
    const live = (this.kv.get<Array<{ n: string; exp: number }>>(nonceKey) ?? []).filter((entry) => entry.exp > now);
    if (live.some((entry) => entry.n === nonce)) {
      this.kv.put(nonceKey, live);
      return false;
    }
    live.push({ n: nonce, exp: now + nonceKeepMs });
    this.kv.put(nonceKey, live.slice(-maxNonces));
    return true;
  }

  getDraft(): Draft | null {
    const stored = draftSchema.safeParse(this.kv.get(draftKey));
    return stored.success ? stored.data : null;
  }

  /** Applies a change to the draft, creating it on first use. Returns when the alarm should next fire. */
  updateDraft(now: number, change: DraftChange): AddResult {
    const current = this.getDraft();
    if (current?.submitting) return { ok: false, reason: "submitting" };
    const draft: Draft = current ?? {
      draftId: crypto.randomUUID(), customerId: null, orderedOn: null, items: [], createdAt: now, updatedAt: now,
    };
    const items = draft.items.map((line) => ({ ...line }));
    for (const line of change.add ?? []) {
      const existing = items.find((entry) => entry.productId === line.productId);
      if (existing) {
        existing.quantity += line.quantity;
        if (existing.quantity > maxLineQuantity) return { ok: false, reason: "quantity_too_large" };
      } else {
        items.push({ ...line });
      }
    }
    if (items.length > maxDraftLines) return { ok: false, reason: "too_many_lines" };
    const next: Draft = {
      ...draft,
      items,
      customerId: change.customerId ?? draft.customerId,
      orderedOn: change.orderedOn ?? draft.orderedOn,
      updatedAt: now,
    };
    this.kv.put(draftKey, next);
    return { ok: true, draft: next, alarmAt: now + draftIdleMs };
  }

  clearDraft(): "cleared" | "empty" | "submitting" {
    const current = this.getDraft();
    if (!current) return "empty";
    if (current.submitting) return "submitting";
    this.kv.delete(draftKey);
    return "cleared";
  }

  /** Freeze the order details across simultaneous calls and across an uncertain database result. */
  beginSubmit(now: number): BeginSubmit {
    const current = this.getDraft();
    if (!current) return { status: "empty" };
    if (!current.customerId || current.items.length === 0) return { status: "incomplete" };
    if (current.submitting) return { status: "ready", draft: current };
    const draft = { ...current, orderedOn: current.orderedOn ?? new Date(now).toISOString().slice(0, 10), submitting: true };
    this.kv.put(draftKey, draft);
    return { status: "ready", draft };
  }

  /**
   * Called after the order is saved. It clears the draft only if it is still the one that was
   * submitted, so a draft started in the meantime is never thrown away by a late retry.
   */
  finishSubmit(draftId: string, saved: boolean): boolean {
    const current = this.getDraft();
    if (!current || current.draftId !== draftId) return false;
    if (saved) {
      this.kv.delete(draftKey);
      return true;
    }
    this.kv.put(draftKey, { ...current, submitting: false });
    return false;
  }

  /**
   * What the alarm does. A draft idle for a day is removed. A draft touched since the alarm was set
   * keeps living, and the alarm moves to its new expiry. Old rate-limit entries are dropped too.
   */
  onAlarm(now: number): { cleared: boolean; nextAlarmAt: number | null } {
    for (const [key, window] of [[rateKey, writeLimit.windowMs], [readRateKey, readLimit.windowMs]] as const) {
      const recent = (this.kv.get<number[]>(key) ?? []).filter((at) => at > now - window);
      if (recent.length > 0) this.kv.put(key, recent); else this.kv.delete(key);
    }
    const nonces = (this.kv.get<Array<{ n: string; exp: number }>>(nonceKey) ?? []).filter((entry) => entry.exp > now);
    if (nonces.length > 0) this.kv.put(nonceKey, nonces); else this.kv.delete(nonceKey);
    const draft = this.getDraft();
    if (!draft) return { cleared: false, nextAlarmAt: null };
    if (now - draft.updatedAt >= draftIdleMs) {
      this.kv.delete(draftKey);
      return { cleared: true, nextAlarmAt: null };
    }
    return { cleared: false, nextAlarmAt: draft.updatedAt + draftIdleMs };
  }
}
