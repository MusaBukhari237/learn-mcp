import {createRoot} from "react-dom/client";
import {Inventory} from "./inventory";
import type {Screen} from "../../src/contracts";
import "./theme.css";
import "./inventory.css";
const view=location.hash.slice(1)==="reorder"?"reorder":"overview";
const sample:Screen={view,currency:"PKR",draft:null,orders:[],products:[
 {sku:"TEA",name:"Breakfast tea · 250 g",supplier:"NORTH",cost:68000,reorder:12,target:36,onHand:4,incoming:0},
 {sku:"RICE",name:"Basmati rice · 5 kg",supplier:"NORTH",cost:175000,reorder:8,target:24,onHand:6,incoming:0},
 {sku:"OIL",name:"Sunflower oil · 1 L",supplier:"EAST",cost:56000,reorder:6,target:30,onHand:16,incoming:0},
 {sku:"SALT",name:"Sea salt · 800 g",supplier:"EAST",cost:11500,reorder:10,target:40,onHand:10,incoming:0}
]};
const preview={callServerTool:async({name}:{name:string})=>{if(name==="open_reorder")return {content:[],structuredContent:{...sample,view:"reorder"}};if(name==="inventory_overview")return {content:[],structuredContent:sample};throw Error("Preview only")}};
createRoot(document.getElementById("root")!).render(<div style={{padding:"16px",maxWidth:760,margin:"auto"}}><p style={{marginBottom:12}}>Local preview · Sample data · Orders disabled</p><Inventory app={preview} {...sample}/></div>);
