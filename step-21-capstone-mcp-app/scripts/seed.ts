import {postgres,type Sql} from "../src/db.ts";
import {pathToFileURL} from "node:url";
export async function seed(sql:Sql,org:string,label:string){
 await sql.query("SELECT set_config('app.tenant_id',$1,true)",[org]);
 await sql.query("INSERT INTO preferences VALUES ($1,'PKR') ON CONFLICT DO NOTHING",[org]);
 await sql.query("INSERT INTO suppliers VALUES ($1,'NORTH',$2,'Seven day delivery. Sealed returns only.'),($1,'EAST',$3,'Five day delivery.') ON CONFLICT DO NOTHING",[org,label+" Traders",label+" Supply"]);
 for(const [sku,name,supplier,cost,reorder,target,units] of [
  ["TEA","Breakfast tea · 250 g","NORTH",68000,12,36,4],["RICE","Basmati rice · 5 kg","NORTH",175000,8,24,6],
  ["OIL","Sunflower oil · 1 L","EAST",56000,6,30,16],["SALT","Sea salt · 800 g","EAST",11500,10,40,10]]){
  const result=await sql.query("INSERT INTO products VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING sku",[org,sku,name,supplier,cost,reorder,target]);
  if(result.rows.length)await sql.query("INSERT INTO movements(org_id,sku,units) VALUES($1,$2,$3)",[org,sku,units]);
 }
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
 const url=process.env.STOCKROOM_OWNER_URL;
 if(!url||!process.env.DEMO_A||!process.env.DEMO_B||process.env.DEMO_A===process.env.DEMO_B)throw Error("Set an owner URL and two different demo memberships.");
 const db=postgres(url);await db.connect();
 try{await db.query("BEGIN");await seed(db,process.env.DEMO_A,"Hillside");await seed(db,process.env.DEMO_B,"Meadow");await db.query("COMMIT")}
 catch(e){await db.query("ROLLBACK");throw e}finally{await db.end()}
}
