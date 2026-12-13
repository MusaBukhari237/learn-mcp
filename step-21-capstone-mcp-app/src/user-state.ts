import {DurableObject} from "cloudflare:workers";
import {consume,reserve} from "./user-state-core";
import {draft,type Draft} from "./contracts";
export class UserState extends DurableObject<Env>{
 take(){return reserve(this.ctx.storage.kv,"writes",20)}
 takeRead(){return reserve(this.ctx.storage.kv,"reads",120)}
 useNonce(id:string){return consume(this.ctx.storage.kv,id)}
 save(value:Draft){this.ctx.storage.kv.put("draft",{value:draft.parse(value),expires:Date.now()+86400000})}
 load(){const data=this.ctx.storage.kv.get<{value:Draft;expires:number}>("draft");return data&&data.expires>Date.now()?data.value:null}
}
