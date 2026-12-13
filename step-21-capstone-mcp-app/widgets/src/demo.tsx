import {useState} from "react";
import {Inventory} from "./inventory";
import {draft,order,type Screen} from "../../src/contracts";
import type {App} from "@modelcontextprotocol/ext-apps";

// This module only enters gallery.html. Nothing here calls a Worker or a supplier.
const view=location.hash.slice(1)==="reorder"?"reorder":"overview";
const sample:Screen={view,currency:"PKR",draft:null,orders:[],products:[
 {sku:"TEA",name:"Breakfast tea · 250 g",supplier:"NORTH",cost:68000,reorder:12,target:36,onHand:4,incoming:0},
 {sku:"RICE",name:"Basmati rice · 5 kg",supplier:"NORTH",cost:175000,reorder:8,target:24,onHand:6,incoming:0},
 {sku:"OIL",name:"Sunflower oil · 1 L",supplier:"EAST",cost:56000,reorder:6,target:30,onHand:16,incoming:0},
 {sku:"SALT",name:"Sea salt · 800 g",supplier:"EAST",cost:11500,reorder:10,target:40,onHand:10,incoming:0}
]};

export function Demo(){
 const [state,update]=useState(sample);
 const [revision,redraw]=useState(0);
 const pending=state.orders.find(o=>o.status==="pending"||o.status==="approved");
 function navigate(data:Screen){
   update(data);
   redraw(n=>n+1);
 }
 const callServerTool:App["callServerTool"]=async ({name,arguments:args})=>{
   let next:Screen={...state};
   switch(name){
    case "inventory_overview": next.view="overview";break;
    case "open_reorder": next.view="reorder";break;
    case "draft_reorder":
     next.view="reorder";
     next.draft=draft.parse(args);
     break;
    case "create_purchase_order":{
     const {poId,...input}=args??{};
     const value=draft.parse(input);
     const lines=value.lines.map(l=>({...l,price:state.products.find(p=>p.sku===l.sku)!.cost}));
     const supplier=state.products.find(p=>p.sku===lines[0].sku)!.supplier;
     const po=order.parse({poId,supplier,status:"pending",lines,note:value.note});
     next.orders=[po,...state.orders];
     next.products=state.products.map(p=>({...p,incoming:p.incoming+(lines.find(l=>l.sku===p.sku)?.quantity??0)}));
     next.view="purchase";next.draft=null;break;
    }
    case "list_purchase_orders":next.view="purchase";break;
    default:throw Error("No offline example for this tool");
   }
   update(next);
   return {content:[],structuredContent:next};
 };
 function advance(){
   if(!pending)return;
   const receive=pending.status==="approved";
   const orders=state.orders.map(o=>o===pending?order.parse({...o,status:receive?"received":"approved"}):o);
   const products=state.products.map(p=>{
     const qty=receive?pending.lines.find(l=>l.sku===p.sku)?.quantity??0:0;
     return {...p,onHand:p.onHand+qty,incoming:p.incoming-qty};
   });
   navigate({...state,orders,products,view:receive?"overview":"purchase"});
 }
 return <div className="preview">
   <div className="demo-bar"><div><strong>Offline walkthrough</strong>
   <p>Sample data · Changes last until you reload. No supplier is contacted.</p></div>
   <button onClick={()=>navigate({...sample,view:"overview"})}>Reset</button></div>
   <Inventory key={revision} app={{callServerTool}} {...state}/>
   <aside className="demo-bar">
    <div><strong>{pending?"Manager simulation":"Buyer walkthrough"}</strong>
     <p>{pending?(pending.status==="pending"?"Review the pending order before approving.":"Record a full delivery to move incoming stock to on hand."):
      state.orders.length?"Delivery recorded. Check the new stock levels.":"Open the reorder form, review the quantities and request approval."}</p>
    </div>
    {pending&&state.view==="purchase"&&<button onClick={advance}>{pending.status==="pending"?"Simulate approval":"Simulate receipt"}</button>}
    {state.view!=="purchase"&&state.orders.length>0&&<button onClick={()=>navigate({...state,view:"purchase"})}>Review orders</button>}
   </aside>
 </div>;
}
