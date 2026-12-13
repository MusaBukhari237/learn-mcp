import type { UserStateClient, UserStateNamespace } from "../src/user-state-client";
import { UserStateCore, type SyncKv } from "../src/user-state-core";

export class MapKv implements SyncKv {
  private readonly entries = new Map<string, unknown>();
  get<T = unknown>(key: string) { return this.entries.get(key) as T | undefined; }
  put(key: string, value: unknown) { this.entries.set(key, structuredClone(value)); }
  delete(key: string) { return this.entries.delete(key); }
}

export class MemoryUserStates implements UserStateNamespace {
  private readonly cores = new Map<string, UserStateCore>();
  /** Every object name that was reached, so a test can check how the names were built. */
  readonly names: string[] = [];
  constructor(private readonly now: () => number) {}

  coreFor(name: string) {
    let core = this.cores.get(name);
    if (!core) {
      core = new UserStateCore(new MapKv());
      this.cores.set(name, core);
      this.names.push(name);
    }
    return core;
  }

  getByName(name: string): UserStateClient {
    const core = this.coreFor(name);
    return {
      take: async () => core.take(this.now()),
      takeRead: async () => core.takeRead(this.now()),
      useNonce: async (nonce) => core.useNonce(this.now(), nonce),
      getDraft: async () => core.getDraft(),
      updateDraft: async (change) => core.updateDraft(this.now(), change),
      clearDraft: async () => core.clearDraft(),
      beginSubmit: async () => core.beginSubmit(this.now()),
      finishSubmit: async (draftId, saved) => core.finishSubmit(draftId, saved),
    };
  }
}
