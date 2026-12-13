import {z} from "zod";
import type {CompanySql} from "./db";
import type {SyncKv} from "./user-state-core";
export const limits={free:100,team:2000,scale:10000};
export const planSchema=z.enum(["free","team","scale"]);
export type Plan=z.infer<typeof planSchema>;
export function take(kv:SyncKv,cap:number,cost:number,now=new Date()){
  const key=now.toISOString().slice(0,7);
  const used=kv.get<number>(key)??0;
  if(used+cost>cap)return {used,allowed:false};
  if(cost)kv.put(key,used+cost);
  return {used:used+cost,allowed:true};
}
export async function planFor(db:CompanySql){
 return db(async(sql,org)=>{
   const result=await sql.query<{plan:string}>("SELECT plan FROM billing_plans WHERE org_id=$1",[org]);
   return planSchema.parse(result.rows[0]?.plan??"free");
 });
}
export async function hasSubscription(db:CompanySql){
 return db(async(sql,org)=>(await sql.query("SELECT org_id FROM billing_plans WHERE org_id=$1 AND cancelled",[org])).rows.length===0);
}
export const checkoutAllowed=(role:string)=>role==="owner"||role==="admin";
const event=z.object({id:z.string().startsWith("evt_"),created:z.int().positive(),livemode:z.literal(false),type:z.string(),
 data:z.object({object:z.object({id:z.string(),subscription:z.string().optional().nullable(),payment_status:z.string().optional()})})});
export async function verifiedEvent(raw:string,header:string,secret:string,now=Math.floor(Date.now()/1000)){
 const fields=header.split(",").map(x=>x.trim().split("="));
 const stamp=fields.find(([name])=>name==="t")?.[1];
 if(!secret?.startsWith("whsec_")||!stamp||!/^\d+$/.test(stamp)||Math.abs(now-Number(stamp))>300)return null;
 const enc=new TextEncoder();
 const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
 for(const [k,s] of fields)if(k==="v1"&&/^[a-f0-9]{64}$/.test(s)){
  const bytes=Uint8Array.from(s.match(/../g)!,x=>parseInt(x,16));
  if(await crypto.subtle.verify("HMAC",key,bytes,enc.encode(stamp+"."+raw))){
   try{return event.parse(JSON.parse(raw))}catch{return null}
  }
 }
 return null;
}
export async function applyEvent(db:CompanySql,e:z.infer<typeof event>){
 const cancelled=e.type==="customer.subscription.deleted";
 const obj=e.data.object;
 if(!cancelled&&(e.type!=="checkout.session.completed"||obj.payment_status!=="paid"||!obj.subscription?.startsWith("sub_")))return "ignored";
 return db(async(sql,org)=>{
  const session=(await sql.query<{session_id:string;plan:Plan;subscription_id:string|null}>(
   "SELECT session_id,plan,subscription_id FROM billing_sessions WHERE org_id=$1 AND "+(cancelled?"subscription_id":"session_id")+"=$2 FOR UPDATE",[org,obj.id])).rows[0];
  if(!session)return "unmapped";
  if(!cancelled&&session.subscription_id&&session.subscription_id!==obj.subscription)return "ignored";
  const seen=await sql.query("INSERT INTO billing_events (org_id,event_id,created) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id",[org,e.id,e.created]);
  if(!seen.rows.length)return "duplicate";
  if(!cancelled&&!session.subscription_id)await sql.query("UPDATE billing_sessions SET subscription_id=$3 WHERE org_id=$1 AND session_id=$2",[org,obj.id,obj.subscription]);
  const updated=await sql.query(`INSERT INTO billing_plans (org_id,plan,changed,session_id,cancelled) VALUES ($1,$2,$3,$4,$5)
   ON CONFLICT(org_id) DO UPDATE SET plan=excluded.plan,changed=excluded.changed,session_id=excluded.session_id,cancelled=excluded.cancelled
   WHERE (billing_plans.changed < excluded.changed OR (billing_plans.changed = excluded.changed AND excluded.cancelled))
     AND (NOT excluded.cancelled OR billing_plans.session_id=excluded.session_id)
     AND NOT (billing_plans.cancelled AND billing_plans.session_id=excluded.session_id)
   RETURNING plan`,[org,cancelled?"free":session.plan,e.created,session.session_id,cancelled]);
  return updated.rows.length?"applied":"stale";
 });
}
