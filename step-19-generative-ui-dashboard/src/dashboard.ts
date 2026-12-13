import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getSettings, type SettingsCache } from "./company-settings";
import { dashboardOutput, widgetUris } from "./contracts";
import type { CompanySql } from "./db";
import type { TenantContext } from "./tenant";
import { read, recover, widgetResult } from "./tool-result";

const input = z.strictObject({ month: z.string().regex(/^20\d\d-(0[1-9]|1[012])$/), focus: z.enum(["overview","trend","accounts"]).default("overview") });
export function registerDashboard(server:McpServer, ctx:TenantContext, db:CompanySql, cache:SettingsCache) {
  registerAppTool(server,"review_sales_month",{
    title:"Monthly sales review", description:"Compare one calendar month with the prior month. Show a dashboard with daily revenue, order count and leading accounts. For a single breakdown across many months use get_sales_summary.",
    inputSchema:input, outputSchema:dashboardOutput, annotations:read, _meta:{ui:{resourceUri:widgetUris.dashboard}}
  },({month,focus})=>recover(async()=>{
    const {currency}=(await getSettings(ctx,db,cache)).settings;
    const rows=await db(async(sql,org)=> (await sql.query<{day:string;orders:number;cents:string;name:string;id:string}>(`
      SELECT to_char(o.ordered_on,'YYYY-MM-DD') AS day, count(distinct o.order_id)::int orders,
        SUM(i.quantity::bigint*i.unit_price_cents)::text cents, c.name, c.customer_id id
      FROM orders o JOIN customers c ON c.org_id=o.org_id AND c.customer_id=o.customer_id JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.order_id
      WHERE o.org_id=$1 AND o.ordered_on >= $2::date-interval '1 month' AND o.ordered_on < $2::date+interval '1 month'
      GROUP BY o.ordered_on,c.customer_id,c.name ORDER BY o.ordered_on,c.customer_id
    `,[org,month+"-01"])).rows);
    const daily=Array.from({length:new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).getUTCDate()},(_,i)=>({date:month+"-"+String(i+1).padStart(2,"0"),cents:0,orders:0}));
    const accounts=new Map<string,{name:string;orders:number;salesCents:number}>();
    let total=0,prior=0,count=0,previousCount=0;
    for(const row of rows){
      const cents=Number(row.cents);
      if(!row.day.startsWith(month)){prior+=cents;previousCount+=row.orders;continue}
      total+=cents;count+=row.orders;
      const day=daily[Number(row.day.slice(-2))-1];day.cents+=cents;day.orders+=row.orders;
      const a=accounts.get(row.id)??{name:row.name,orders:0,salesCents:0};
      a.orders+=row.orders;a.salesCents+=cents;accounts.set(row.id,a);
    }
    const money=new Intl.NumberFormat("en",{style:"currency",currency});
    const amount=money.format(total/10**(money.resolvedOptions().maximumFractionDigits??2));
    const parts:unknown[]=[];
    if(!count) parts.push({type:"abstain",props:{title:"No orders in "+month,reason:"Check another month. No forecast was inferred."}});
    else {
      if(prior>0 && previousCount>0){
        parts.push({type:"kpi",props:{label:"Revenue · "+month,value:amount,delta:100*(total/prior-1),sparkline:daily.map(d=>d.cents)}},
          {type:"kpi",props:{label:"Orders",value:String(count),delta:100*(count/previousCount-1),sparkline:daily.map(d=>d.orders)}});
      }else parts.push({type:"abstain",props:{title:amount+" · "+count+" orders",reason:"No prior revenue for a percentage comparison."}});
      if(focus!=="accounts")parts.push({type:"trend",props:{title:"Daily revenue",period:month,currency,points:daily}});
      if(focus!=="trend")parts.push({type:"accounts",props:{currency,accounts:[...accounts.values()].sort((a,b)=>b.salesCents-a.salesCents).slice(0,10)}});
    }
    const data=dashboardOutput.parse({parts});
    return widgetResult(data,month+" · "+amount+" from "+count+" orders",JSON.stringify(data),{untrusted:["parts[].props.accounts[].name"]});
  },"Check the month and retry the review."));
}
