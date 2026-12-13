import {expect,it} from "vitest";
import {env} from "cloudflare:workers";
import {connect,signup,registerDcr,mcpRequest,expectJson} from "./auth-client";
it("requires a signed-in user, publishes inventory tools only and rejects a revoked membership",async()=>{
 expect((await mcpRequest(undefined,"tools/list")).status).toBe(401);
 const a=await signup("Hillside Manager");
 const grant=await connect(await registerDcr(),a.cookie,a.orgId);
 const body=JSON.stringify(await expectJson(await mcpRequest(grant.access_token,"tools/list")));
 expect(body).toContain("approve_purchase_order");expect(body).not.toContain("list_orders");
 await env.AUTH_DB.prepare('DELETE FROM member WHERE "userId"=? AND "organizationId"=?').bind(a.userId,a.orgId).run();
 expect((await mcpRequest(grant.access_token,"tools/list")).status).toBe(403);
});
