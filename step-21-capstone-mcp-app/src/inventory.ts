import {z} from "zod";
import {draft,order,product,supplier,type Draft} from "./contracts";
import type {CompanySql,Sql} from "./db";
import {canAdminister,type Principal,type TenantContext} from "./tenant";

export const catalog=(db:CompanySql)=>db(async(sql,org)=>z.array(product).parse((await sql.query(`
 SELECT p.sku,p.name,p.supplier,p.cost,p.reorder_at AS "reorder",p.target,
 COALESCE((SELECT sum(m.units)::int FROM movements m WHERE m.org_id=p.org_id AND m.sku=p.sku),0) AS "onHand",
 COALESCE((SELECT sum(l.quantity)::int FROM po_lines l JOIN purchase_orders o USING(org_id,po_id)
 WHERE l.org_id=p.org_id AND l.sku=p.sku AND o.status IN ('pending','approved')),0) AS incoming
 FROM products p WHERE p.org_id=$1 ORDER BY p.sku`,[org])).rows));
export const suppliers=(db:CompanySql)=>db(async(sql,org)=>z.array(supplier).parse((await sql.query("SELECT code,name,terms FROM suppliers WHERE org_id=$1 ORDER BY code",[org])).rows));
async function orders(sql:Sql,org:string,id?:string){
 return z.array(order).parse((await sql.query(`
 SELECT o.po_id AS "poId",o.supplier,o.status,o.note,json_agg(json_build_object('sku',l.sku,'quantity',l.quantity,'price',l.price) ORDER BY l.sku) AS lines
 FROM purchase_orders o JOIN po_lines l USING(org_id,po_id)
 WHERE o.org_id=$1 AND ($2::uuid IS NULL OR o.po_id=$2)
 GROUP BY o.org_id,o.po_id ORDER BY o.created DESC,o.po_id LIMIT 30`,[org,id??null])).rows);
}
export const history=(db:CompanySql,id?:string)=>db((sql,org)=>orders(sql,org,id));
type Current=()=>Promise<Principal|null>;
async function checkNow(ctx:TenantContext,current:Current,manager:boolean){
 const user=await current();
 if(!user||user.orgId!==ctx.orgId||user.userId!==ctx.userId||(manager&&!canAdminister(user)))throw Error("Access changed");
}
async function quoted(sql:Sql,org:string,value:Draft){
 const lines=draft.parse(value).lines;
 const result=await sql.query<{sku:string;supplier:string;cost:number}>("SELECT sku,supplier,cost FROM products WHERE org_id=$1 AND sku=ANY($2::text[]) ORDER BY sku",[org,lines.map(x=>x.sku)]);
 if(result.rows.length!==lines.length||new Set(result.rows.map(x=>x.supplier)).size!==1)throw Error("Check supplier and SKUs");
 return result.rows;
}
export const validateDraft=(db:CompanySql,d:Draft)=>db((sql,org)=>quoted(sql,org,d));
export async function create(db:CompanySql,ctx:TenantContext,current:Current,id:string,d:Draft){
 return db(async(sql,org)=>{
  const rows=await quoted(sql,org,d);
  await checkNow(ctx,current,false);
  const inserted=await sql.query("INSERT INTO purchase_orders(org_id,po_id,supplier,author,note) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING po_id",[org,id,rows[0].supplier,ctx.userId,d.note]);
  if(inserted.rows.length){
   for(const p of rows)await sql.query("INSERT INTO po_lines VALUES($1,$2,$3,$4,$5)",[org,id,p.sku,d.lines.find(l=>l.sku===p.sku)!.quantity,p.cost]);
  }
  const existing=(await orders(sql,org,id))[0];
  if(!existing||existing.note!==d.note||existing.lines.length!==d.lines.length||!existing.lines.every(l=>d.lines.some(x=>x.sku===l.sku&&x.quantity===l.quantity)))throw Error("Order ID already in use");
  return existing;
 });
}
export type Action="approve"|"receive"|"cancel";
export async function transition(db:CompanySql,ctx:TenantContext,current:Current,id:string,action:Action){
 if(!canAdminister(ctx))throw Error("Manager required");
 return db(async(sql,org)=>{
  const row=(await sql.query<{status:string}>("SELECT status FROM purchase_orders WHERE org_id=$1 AND po_id=$2 FOR UPDATE",[org,id])).rows[0];
  if(!row)throw Error("Order unavailable");
  const next={approve:"approved",cancel:"cancelled",receive:"received"}[action];
  if(row.status===next)return (await orders(sql,org,id))[0];
  if(row.status!==(action==="receive"?"approved":"pending"))throw Error("Invalid transition");
  await checkNow(ctx,current,true);
  await sql.query("UPDATE purchase_orders SET status=$3 WHERE org_id=$1 AND po_id=$2",[org,id,next]);
  if(action==="receive")await sql.query("INSERT INTO movements(org_id,sku,units,po_id) SELECT org_id,sku,quantity,po_id FROM po_lines WHERE org_id=$1 AND po_id=$2",[org,id]);
  return (await orders(sql,org,id))[0];
 });
}
