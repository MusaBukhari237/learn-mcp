import {expect,it} from "vitest";
import {createHmac} from "node:crypto";
import {applyEvent,verifiedEvent,planFor,take,hasSubscription,checkoutAllowed} from "../../src/billing";
import {createWorld,people} from "./world";
import {tenantDb} from "../../src/tenant-router";
import {MapKv} from "../user-state-fixture";

it("accepts a current signed sandbox event only",async()=>{
 const raw=JSON.stringify({type:"checkout.session.completed",livemode:false,id:"evt_fixture",created:1000,data:{object:{id:"cs_test_fixture"}}});
 const key="whsec_fixture";
 const sig="t=1000,v1="+createHmac("sha256",key).update("1000."+raw).digest("hex");
 expect(await verifiedEvent(raw,sig,key,1000)).toBeTruthy();
 expect(await verifiedEvent(raw+" ",sig,key,1000)).toBeNull();
 expect(await verifiedEvent(raw,sig,key,1301)).toBeNull();
 expect(await verifiedEvent(raw,sig,"wrong",1000)).toBeNull();
});
it("serializes the final three slots and rolls over at UTC month start",async()=>{
 const kv=new MapKv();
 const calls=await Promise.all(Array.from({length:20},async()=>take(kv,3,1,new Date("2026-03-31T23:59Z"))));
 expect(calls.filter(x=>x.allowed)).toHaveLength(3);
 expect(take(kv,3,1,new Date("2026-04-01T00:00Z")).used).toBe(1);
 expect(checkoutAllowed("member")).toBe(false);
});
it("uses the saved plan, handles replay, stale events and cancellation across tenants",async()=>{
 const w=await createWorld();
 try{
  const a=tenantDb(w.env,people.harborAdmin,w.connect),b=tenantDb(w.env,people.summitAdmin,w.connect);
  await a((sql,org)=>sql.query("INSERT INTO billing_sessions(org_id,session_id,plan) VALUES($1,'cs_test_demo','team')",[org]));
  const e={id:"evt_1",created:10,livemode:false as const,type:"checkout.session.completed",data:{object:{id:"cs_test_demo",subscription:"sub_demo",payment_status:"paid",metadata:{org:people.summitAdmin.orgId,plan:"scale"}}}};
  expect(await applyEvent(b,e)).toBe("unmapped");
  expect(await applyEvent(a,e)).toBe("applied");expect(await applyEvent(a,e)).toBe("duplicate");
  expect(await planFor(a)).toBe("team");expect(await planFor(b)).toBe("free");
  const deleted={...e,type:"customer.subscription.deleted",id:"evt_2",data:{object:{id:"sub_demo"}},created:11};
  expect(await hasSubscription(a)).toBe(true);
  expect(await applyEvent(a,deleted)).toBe("applied");
  expect(await hasSubscription(a)).toBe(false);expect(await hasSubscription(b)).toBe(true);
  expect(await applyEvent(a,{...e,id:"evt_late"})).toBe("stale");
  expect(await planFor(a)).toBe("free");
 }finally{await w.close()}
});
