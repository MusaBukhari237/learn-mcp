import {applyEvent,verifiedEvent} from "./billing";
import {connectPostgres,forTenant,lookupBillingRoute,type CompanySql} from "./db";
import {z} from "zod";

export async function checkout(db:CompanySql,key:string,origin:string,plan:"team"|"scale"){
 // Test mode only: a secret (sk), restricted (rk) or unclaimed-sandbox (rkcs) key. A live key is refused.
 if(!/^(sk|rk|rkcs)_test_/.test(key??""))throw Error("Sandbox required");
 const body=new URLSearchParams({mode:"subscription",success_url:origin+"/billing/return",cancel_url:origin+"/billing/return",
 "line_items[0][quantity]":"1","line_items[0][price_data][currency]":"usd",
 "line_items[0][price_data][unit_amount]":plan==="team"?"2900":"7900",
 "line_items[0][price_data][recurring][interval]":"month",
 "line_items[0][price_data][product_data][name]":"Stockroom "+plan});
 // "manual", not "error": this compatibility date has no "error" mode, and a redirect is refused by the ok check.
 const response=await fetch("https://api.stripe.com/v1/checkout/sessions",{method:"POST",redirect:"manual",
   headers:{authorization:"Bearer "+key},body,signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error("Checkout unavailable");
 const session=z.object({id:z.string().startsWith("cs_test_"),url:z.string().startsWith("https://checkout.stripe.com/"),livemode:z.literal(false)}).parse(await response.json());
 await db((sql,org)=>sql.query("INSERT INTO billing_sessions(org_id,session_id,plan) VALUES ($1,$2,$3)",[org,session.id,plan]));
 return session.url;
}
export async function webhook(request:Request,secret:string,bindings:Hyperdrive[]){
 const raw=await request.text();
 if(raw.length>262144)return new Response(null,{status:413});
 const event=await verifiedEvent(raw,request.headers.get("stripe-signature")??"",secret);
 if(!event)return new Response(null,{status:400});
 if(!["customer.subscription.deleted","checkout.session.completed"].includes(event.type))return new Response(null,{status:204});
 for(const binding of bindings){
  const open=()=>connectPostgres(binding.connectionString);
  const conn=await open();
  let orgId:string|undefined;
  try{orgId=await lookupBillingRoute(conn,event.data.object.id)}finally{await conn.close()}
  if(orgId){
   const state=await applyEvent(forTenant(open,{orgId}),event);
   return new Response(null,{status:state==="unmapped"?503:204});
  }
 }
 // A subscription deletion can arrive before Checkout completion. Ask Stripe to retry.
 return new Response(null,{status:503});
}
