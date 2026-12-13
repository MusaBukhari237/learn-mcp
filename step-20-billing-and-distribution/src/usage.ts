import {DurableObject} from "cloudflare:workers";
import {take} from "./billing";
export class MonthlyUsage extends DurableObject<Env>{
  reserve(cap:number,cost:number){
    if(!Number.isSafeInteger(cost)||cost<0||!Number.isSafeInteger(cap)||cap<0)throw Error("Invalid usage");
    return take(this.ctx.storage.kv,cap,cost);
  }
}
