import {it,expect} from "vitest";
import {createWorld,people} from "./world";
it("only the connected company contributes to the ranking and daily totals",async()=>{
 const world=await createWorld();
 try{
 const result=await world.call(people.summitAdmin,"review_sales_month",{month:"2026-02"});
 expect(result.text).toContain("Summit Outfitters");
 const parts=result.data!.parts;
 expect(parts.find((p:{type:string})=>p.type==="trend").props.points[9].cents).toBe(2*4200);
 for(const actor of [people.harborAdmin,people.ridgeAdmin]){
  const other=await world.call(actor,"review_sales_month",{month:"2026-02"});
  expect(other.isError).toBe(false);expect(other.text).not.toContain("Summit Outfitters");
 }
 expect((await world.call(people.summitAdmin,"review_sales_month",{month:"2026-02",orgId:"demo-harbor"})).isError).toBe(true);
 }finally{await world.close()}
});
