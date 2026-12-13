export type RateVerdict={allowed:true}|{allowed:false;limit:number;windowSeconds:number;retryAfterSeconds:number};
export interface Storage {get<T>(key:string):T|undefined;put(key:string,value:unknown):void}
export function reserve(kv:Storage,key:string,limit:number,now=Date.now()):RateVerdict{
 const times=(kv.get<number[]>(key)??[]).filter(t=>t>now-60000);
 if(times.length>=limit)return {allowed:false,limit,windowSeconds:60,retryAfterSeconds:Math.ceil((times[0]+60000-now)/1000)};
 kv.put(key,[...times,now]);return {allowed:true};
}
export function consume(kv:Storage,nonce:string,now=Date.now()){
 const live=(kv.get<{id:string;at:number}[]>("used")??[]).filter(x=>x.at>now-360000);
 if(live.some(x=>x.id===nonce))return false;
 kv.put("used",[...live,{id:nonce,at:now}]);return true;
}
