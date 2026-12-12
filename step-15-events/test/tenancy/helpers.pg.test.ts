import { describe, expect, it } from "vitest";
import {
  belongsToTenant, openEnvelope, principalSchema, tenantContextSchema, tenantKey, tenantObjectName, toEnvelope,
} from "../../src/tenant";
import { databaseFor, tenantDb, TenantRoutingError } from "../../src/tenant-router";

const alice = { orgId: "org-alice", userId: "user-1", requestId: "3f1d4f9e-9b0e-4a3b-8f5e-2f2b7a9d4c11" };
const bob = { orgId: "org-bob", userId: "user-2", requestId: "c4a5e8f2-7b3d-4f10-9a6e-0d1e2f3a4b5c" };

describe("tenant-scoped names", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(alice, "settings")).toBe("org:org-alice:settings");
    expect(tenantKey(alice, "cache", "orders", "page-1")).toBe("org:org-alice:cache:orders:page-1");
    expect(tenantKey(alice, "settings")).not.toBe(tenantKey(bob, "settings"));
    expect(belongsToTenant(alice, tenantKey(alice, "settings"))).toBe(true);
    expect(belongsToTenant(bob, tenantKey(alice, "settings"))).toBe(false);
  });

  it("refuses a key part that could reach into another company's namespace", () => {
    for (const part of ["org:org-bob:settings", "a:b", "", " settings", "../x", "a".repeat(65)]) {
      expect(() => tenantKey(alice, part), part).toThrow();
    }
    expect(() => tenantKey(alice)).toThrow();
    expect(() => tenantKey({ orgId: "org:evil" }, "settings")).toThrow();
  });

  it("names Durable Objects by company and user, or by company alone", () => {
    expect(tenantObjectName(alice)).toBe("org:org-alice:user:user-1");
    expect(tenantObjectName(alice, "company")).toBe("org:org-alice");
    expect(tenantObjectName(alice)).not.toBe(tenantObjectName({ ...alice, orgId: "org-bob" }));
    expect(() => tenantObjectName({ orgId: "a:b", userId: "u" })).toThrow();
  });
});

describe("tenant envelope", () => {
  it("carries the company, user and request, and nothing else", () => {
    expect(toEnvelope({ ...alice, role: "admin", tier: "shared" } as never)).toEqual(alice);
    expect(openEnvelope(alice, "org-alice")).toEqual(alice);
  });

  it("is refused when it is malformed or belongs to another company", () => {
    expect(() => openEnvelope(alice, "org-bob")).toThrow(/another company/);
    expect(() => openEnvelope({ orgId: "org-alice" })).toThrow();
    expect(() => openEnvelope({ ...alice, requestId: "not-a-uuid" })).toThrow();
    expect(() => openEnvelope(null)).toThrow();
  });
});

describe("tenant context", () => {
  const base = { userId: "u1", orgId: "o1", role: "member" as const };

  it("accepts a shared company with no binding and an enterprise company with one", () => {
    expect(principalSchema.safeParse({ ...base, tier: "shared", databaseBinding: null }).success).toBe(true);
    expect(principalSchema.safeParse({ ...base, tier: "enterprise", databaseBinding: "HYPERDRIVE_DEDICATED_1" }).success).toBe(true);
  });

  it("rejects an inconsistent tier, the shared binding as a dedicated one and a request without an ID", () => {
    expect(principalSchema.safeParse({ ...base, tier: "enterprise", databaseBinding: null }).success).toBe(false);
    expect(principalSchema.safeParse({ ...base, tier: "shared", databaseBinding: "HYPERDRIVE_DEDICATED_1" }).success).toBe(false);
    expect(principalSchema.safeParse({ ...base, tier: "enterprise", databaseBinding: "AUTH_DB" }).success).toBe(false);
    expect(principalSchema.safeParse({ ...base, tier: "enterprise", databaseBinding: "HYPERDRIVE" }).success).toBe(false);
    expect(tenantContextSchema.safeParse({ ...base, tier: "shared", databaseBinding: null }).success).toBe(false);
  });
});

describe("tenant router", () => {
  const env = {
    HYPERDRIVE: { connectionString: "shared-url" },
    HYPERDRIVE_DEDICATED_1: { connectionString: "dedicated-url" },
    HYPERDRIVE_EMPTY: { connectionString: "" },
    AUTH_DB: { connectionString: "not-a-database" },
  };

  it("sends a shared company to the shared Hyperdrive and an enterprise one to its own", () => {
    expect(databaseFor(env, { orgId: "a", tier: "shared", databaseBinding: null })).toBe("shared-url");
    expect(databaseFor(env, { orgId: "b", tier: "enterprise", databaseBinding: "HYPERDRIVE_DEDICATED_1" })).toBe("dedicated-url");
  });

  it("fails closed when the binding is wrong, missing, empty or not a Hyperdrive name", () => {
    for (const databaseBinding of ["HYPERDRIVE_MISSING", "HYPERDRIVE_EMPTY", "AUTH_DB", "HYPERDRIVE", null, "hyperdrive_dedicated_1"]) {
      expect(() => databaseFor(env, { orgId: "b", tier: "enterprise", databaseBinding }), String(databaseBinding)).toThrow(TenantRoutingError);
    }
    expect(() => databaseFor({}, { orgId: "a", tier: "shared", databaseBinding: null })).toThrow(TenantRoutingError);
  });

  it("opens no connection until a tool runs, and reports a routing failure without naming the binding", async () => {
    let opened = 0;
    const withCompany = tenantDb(env, { orgId: "b", tier: "enterprise", databaseBinding: "HYPERDRIVE_MISSING" }, async () => {
      opened++;
      throw new Error("should not connect");
    });
    expect(opened).toBe(0);
    await expect(withCompany(async () => 1)).rejects.toThrow("This company's database is not available.");
    expect(opened).toBe(0);
  });
});
