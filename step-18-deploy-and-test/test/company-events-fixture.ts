import { CompanyEventsCore } from "../src/company-events-core";
import type { CompanyEventsClient, CompanyEventsNamespace } from "../src/company-events-client";
import { MapKv } from "./user-state-fixture";

/** The same rules as the real Durable Object, with a clock the tests can move, one object for each company name. */
export class MemoryCompanyEvents implements CompanyEventsNamespace {
  private readonly cores = new Map<string, CompanyEventsCore>();
  /** Every object name that was reached, so a test can check how the names were built. */
  readonly names: string[] = [];
  constructor(private readonly now: () => number) {}

  coreFor(name: string) {
    let core = this.cores.get(name);
    if (!core) {
      core = new CompanyEventsCore(new MapKv());
      this.cores.set(name, core);
      this.names.push(name);
    }
    return core;
  }

  getByName(name: string): CompanyEventsClient {
    const core = this.coreFor(name);
    return {
      isVerified: async (userId, url) => core.isVerified(userId, url, this.now()),
      markVerified: async (userId, url) => core.markVerified(userId, url, this.now()),
      subscribe: async (input) => core.subscribe(this.now(), input),
      unsubscribe: async (id, userId) => core.unsubscribe(this.now(), id, userId),
      terminate: async (id) => core.terminate(this.now(), id),
      matching: async (name, occurredAt) => core.matching(this.now(), name, occurredAt),
      target: async (id, userId) => core.target(this.now(), id, userId),
      record: async (id, outcome) => core.record(this.now(), id, outcome),
    };
  }
}
