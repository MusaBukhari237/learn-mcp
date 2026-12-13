import {CLIENT_CAPABILITIES_META_KEY,inputRequired,type ClientCapabilities,type McpServer} from "@modelcontextprotocol/server";
import {registerAppTool} from "@modelcontextprotocol/ext-apps/server";
import {z} from "zod";
import {checkoutAllowed,limits,planFor} from "./billing";
import {checkout} from "./checkout";
import type {CompanySql} from "./db";
import {billingOutput,widgetUris} from "./contracts";
import {argumentsDigest,confirmationCodec} from "./confirm";
import type {TenantContext} from "./tenant";
import {read,toolError,toolResult,widgetResult,recover} from "./tool-result";

export interface Billing {
 reserve(cap:number,cost:number): Promise<{used:number;allowed:boolean}>;
 listed:boolean;
 key:string;
 origin:string;
}

export async function meter(db:CompanySql,billing:Billing,name:string){
 const plan=await planFor(db).catch(()=>null);
 if(!plan)return "Could not check the company plan. No action was taken. Retry shortly.";
 const cost=["upgrade_plan","get_my_plan"].includes(name)?0:1;
 const {allowed}=await billing.reserve(limits[plan],cost).catch(()=>({allowed:false}));
 return allowed?null:billing.listed?"Monthly allowance reached. Ask your administrator.":"Monthly allowance reached. Ask a company admin to call upgrade_plan for a secure Checkout link, or wait until next UTC month.";
}
export function billingTools(server:McpServer,ctx:TenantContext,db:CompanySql,billing:Billing,secret:string|undefined){
 if(billing.listed)return;
 registerAppTool(server,"get_my_plan",{title:"Current usage",description:"Show this company’s current plan and monthly tool allowance.",annotations:read,
  inputSchema:z.strictObject({}),outputSchema:billingOutput,_meta:{ui:{resourceUri:widgetUris.plan}}},
  ()=>recover(async()=>{
   const plan=await planFor(db),limit=limits[plan],{used}=await billing.reserve(limit,0);
   return widgetResult({plan,used,limit},plan+" · "+used+" of "+limit+" calls","Resets at the start of the next UTC month.");
  },"Usage is unavailable. Try again."));
 server.registerTool("upgrade_plan",{description:"Owner or admin only. Open Stripe sandbox checkout for Team ($29/mo) or Scale ($79/mo). No card details in chat.",
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true},
  inputSchema:z.strictObject({plan:z.enum(["team","scale"])}),outputSchema:z.object({status:z.string(),url:z.string().optional()})},
  async({plan},context)=>{
    if(!checkoutAllowed(ctx.role))return toolError("Only company owners and admins can upgrade.");
    const codec=confirmationCodec(secret,ctx);
    if(!codec)return toolError("Checkout confirmations unavailable.");
    const digest=await argumentsDigest({plan});
    const state=context.mcpReq.requestState<{tool:string;args:string;mode:string}>();
    if(state){
      if(state.tool!=="upgrade_plan"||state.args!==digest||state.mode!=="elicit")return toolError("Restart checkout.");
      return toolResult({status:"pending"},"Check get_my_plan. Only a verified payment changes your plan.");
    }
    const caps=(context.mcpReq.envelope as Record<string,unknown>)?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities|undefined;
    const url=await checkout(db,billing.key,billing.origin,plan).catch(()=>null);
    if(!url)return toolError("Sandbox checkout unavailable. Ask your administrator to check test credentials.");
    if((caps??server.server.getClientCapabilities())?.elicitation?.url){
      return inputRequired({inputRequests:{pay:inputRequired.elicitUrl({url,message:"Complete test checkout on Stripe. Never enter payment details in chat."})},
        requestState:await codec.mint({v:1,mode:"elicit",org:ctx.orgId,user:ctx.userId,tool:"upgrade_plan",args:digest,nonce:crypto.randomUUID()},context)});
    }
    return toolResult({status:"pending",url},"Open Stripe Checkout outside the chat: "+url);
  });
}
