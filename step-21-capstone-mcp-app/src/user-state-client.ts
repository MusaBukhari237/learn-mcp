import type {Draft} from "./contracts";
import type {RateVerdict} from "./user-state-core";
import {tenantObjectName,type TenantContext} from "./tenant";
export interface UserStateClient {take():Promise<RateVerdict>;takeRead():Promise<RateVerdict>;useNonce(nonce:string):Promise<boolean>;save(value:Draft):Promise<void>;load():Promise<Draft|null>}
export const userStateFor=(namespace:{getByName(name:string):UserStateClient},ctx:TenantContext)=>namespace.getByName(tenantObjectName(ctx));
