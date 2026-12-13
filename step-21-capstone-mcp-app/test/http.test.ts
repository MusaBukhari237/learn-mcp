import {expect,it} from "vitest";
import {z} from "zod";
import cases from "../evals/cases.json";
import {env} from "cloudflare:workers";
import {connect,signup,registerDcr,mcpRequest,expectJson} from "./auth-client";
it("requires a signed-in user, publishes inventory tools only and rejects a revoked membership",async()=>{
 expect((await mcpRequest(undefined,"tools/list")).status).toBe(401);
 const a=await signup("Hillside Manager");
 const grant=await connect(await registerDcr(),a.cookie,a.orgId);
 const listing=await expectJson(await mcpRequest(grant.access_token,"tools/list"));
 const body=JSON.stringify(listing);
 // This contract check cannot measure a model's ability to choose the right tool.
 const {result:{tools}}=z.object({result:z.object({tools:z.array(z.object({
  name:z.string(),inputSchema:z.object({properties:z.record(z.string(),z.unknown()).optional()}),
  _meta:z.object({ui:z.object({resourceUri:z.string()}).optional()}).optional(),
 }))})}).parse(listing);
 expect(new Set(cases.map(c=>c.id)).size).toBe(30);
 for(const c of cases){
  const tool=tools.find(t=>t.name===c.tool);
  expect(tool,"Missing tool for case "+c.id).toBeDefined();
  for(const key of Object.keys(c.args))expect(tool?.inputSchema.properties).toHaveProperty(key);
  expect(tool?._meta?.ui?.resourceUri??null,"Wrong view for case "+c.id)
    .toBe(c.widget?"ui://stockroom/"+c.widget+".html":null);
 }
 expect(body).toContain("approve_purchase_order");expect(body).not.toContain("list_orders");
 await env.AUTH_DB.prepare('DELETE FROM member WHERE "userId"=? AND "organizationId"=?').bind(a.userId,a.orgId).run();
 expect((await mcpRequest(grant.access_token,"tools/list")).status).toBe(403);
});
