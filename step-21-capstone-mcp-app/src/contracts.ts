import {z} from "zod";
export const sku=z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
export const line=z.strictObject({sku,quantity:z.int().min(1).max(10000)});
export const draft=z.strictObject({lines:z.array(line).min(1).max(20).refine(lines=>new Set(lines.map(l=>l.sku)).size===lines.length,"Combine duplicate SKUs"),note:z.string().trim().max(300).default("")});
export const product=z.object({sku,name:z.string(),supplier:sku,cost:z.int(),onHand:z.int(),incoming:z.int(),reorder:z.int(),target:z.int()});
export const supplier=z.object({code:sku,name:z.string(),terms:z.string()});
export const order=z.object({poId:z.uuid(),supplier:sku,status:z.enum(["pending","approved","received","cancelled"]),note:z.string(),lines:z.array(line.extend({price:z.int()}))});
export const screen=z.object({view:z.enum(["stock","overview","reorder","purchase"]),currency:z.string().regex(/^[A-Z]{3}$/),products:z.array(product),orders:z.array(order),draft:draft.nullable(),
 /** Totals of the products shown, so the model quotes them instead of adding up rows. Value is in minor units at cost. */
 summary:z.object({low:z.int(),units:z.int(),incoming:z.int(),value:z.int()}).optional()});
export type Screen=z.infer<typeof screen>;
export type Draft=z.infer<typeof draft>;
export const needsOrder=(p:Screen["products"][number])=>p.onHand+p.incoming<p.reorder;
export const summarize=(rows:Screen["products"])=>({low:rows.filter(needsOrder).length,units:rows.reduce((s,p)=>s+p.onHand,0),incoming:rows.reduce((s,p)=>s+p.incoming,0),value:rows.reduce((s,p)=>s+p.onHand*p.cost,0)});
