import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";

it("reserves exactly three remaining calls in a burst and isolates another company", async () => {
  const account = (orgId: string) => exports.MonthlyUsage.getByName(
    tenantObjectName({ orgId, userId: "buyer" }, "company"),
  );
  const first = account(crypto.randomUUID());
  await first.reserve(100, 97);
  const burst = await Promise.all(Array.from({ length: 20 }, () => first.reserve(100, 1)));
  expect(burst.filter(r => r.allowed)).toHaveLength(3);
  expect(await first.reserve(100, 0)).toEqual({ allowed: true, used: 100 });
  expect(await account(crypto.randomUUID()).reserve(100, 1)).toEqual({ allowed: true, used: 1 });
});
