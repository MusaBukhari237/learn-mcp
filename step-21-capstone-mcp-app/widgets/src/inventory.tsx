import {useState} from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import {screen,summarize,needsOrder,type Screen} from "../../src/contracts";

const titles={overview:"Inventory overview",stock:"Stock levels",reorder:"Reorder stock",purchase:"Purchase orders"};
function formValues(data: Screen) {
 const supplier = data.products.find(p=>data.draft?.lines.some(l=>l.sku===p.sku))?.supplier
   ?? data.products.find(needsOrder)?.supplier ?? data.products[0]?.supplier;
 const amounts = Object.fromEntries(data.products.map(p=>[p.sku,
   data.draft ? data.draft.lines.find(l=>l.sku===p.sku)?.quantity ?? 0
     : needsOrder(p) ? Math.min(10000,p.target-p.onHand-p.incoming) : 0]));
 return {supplier, amounts, note:data.draft?.note??""};
}
export function Inventory({app,...initial}:Screen & {app:Pick<App,"callServerTool">}){
 const [data,setData]=useState<Screen>(initial);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [onlyLow,setOnlyLow]=useState(false);
 const [supplier,setSupplier]=useState(()=>formValues(data).supplier);
 const [amounts,setAmounts]=useState<Record<string,number>>(()=>formValues(data).amounts);
 const [note,setNote]=useState(data.draft?.note??"");
 const [id,setId]=useState(()=>crypto.randomUUID());
 const {products,view,orders,currency}=data,stats=summarize(products);
 const money=(cents:number)=>new Intl.NumberFormat("en",{style:"currency",currency}).format(cents/100);
 const selected=products.filter(p=>p.supplier===supplier);
 const lines=selected.filter(p=>amounts[p.sku]>0).map(p=>({sku:p.sku,quantity:amounts[p.sku]}));
 async function call(name:string,args:Record<string,unknown>={}){
  setBusy(true);setMessage("");
  try{
   const result=await app.callServerTool({name,arguments:args});
   const parsed=screen.safeParse(result.structuredContent);
   if(result.isError||!parsed.success)throw Error();
   if(name==="open_reorder"){
    const values=formValues(parsed.data);
    setSupplier(values.supplier);setAmounts(values.amounts);setNote(values.note);setId(crypto.randomUUID());
   }
   setData(parsed.data);
   if(name==="draft_reorder")setMessage("Draft saved for 24 hours.");
   if(name==="create_purchase_order"){setMessage("Order recorded. Manager approval pending.");setId(crypto.randomUUID())}
  }catch{setMessage("Could not verify the result. Check purchase orders before retrying.")}
  finally{setBusy(false)}
 }
 return <article className="inv" aria-busy={busy}>
  <header><div><small>STOCKROOM / INVENTORY</small><h1>{titles[view]}</h1></div>
   {view!=="overview"&&<button type="button" disabled={busy} onClick={()=>call("inventory_overview")}>Overview</button>}
   {view!=="reorder"&&<button disabled={busy} onClick={()=>call(view==="purchase"?"list_purchase_orders":view==="overview"?"inventory_overview":"list_stock")}>Refresh</button>}</header>
  {(view==="overview"||view==="stock")&&<>
   <div className="numbers">
    <div><span>On hand</span><strong>{stats.units}</strong></div>
    <div className="warn"><span>Reorder</span><strong>{stats.low} {stats.low===1?"SKU":"SKUs"}</strong></div>
    <div><span>Incoming</span><strong>{stats.incoming}</strong></div>
   </div>
   {view==="overview"&&<div className="valuation"><span>Inventory at cost</span><strong>{money(stats.value)}</strong></div>}
   <div className="actions"><button aria-pressed={onlyLow} onClick={()=>setOnlyLow(!onlyLow)}>{onlyLow?"Show all":"Needs reorder"}</button>
    <button className="primary" disabled={busy} onClick={()=>call("open_reorder")}>Prepare reorder →</button></div>
   <div className="scroll"><table><thead><tr><th>Product</th><th>Stock</th><th>Due</th><th>Trigger</th></tr></thead>
    <tbody>{products.filter(p=>!onlyLow||needsOrder(p)).map(p=><tr key={p.sku}><th>{p.name}<small>{p.sku} · {p.supplier}</small>
     <meter aria-label={p.sku+" target coverage"} max={p.target} value={Math.min(p.target,Math.max(0,p.onHand))}/></th>
     <td><b className={needsOrder(p)?"low":"ok"}>{p.onHand}</b></td><td>{p.incoming}</td><td>{p.reorder}</td></tr>)}</tbody></table></div>
   {(!products.length||onlyLow&&!stats.low)&&<p>No matching products.</p>}
  </>}
  {view==="reorder"&&(products.length?<form onSubmit={e=>{e.preventDefault();void call("create_purchase_order",{poId:id,lines,note})}}>
    <label>Supplier<select value={supplier} onChange={e=>setSupplier(e.target.value)}>{[...new Set(products.map(p=>p.supplier))].map(s=><option key={s}>{s}</option>)}</select></label>
    {selected.map(p=><label className="entry" key={p.sku}><span>{p.name}<small>{p.onHand} on hand · {p.incoming} due · {money(p.cost)} each</small></span><input aria-label={p.sku+" quantity"} type="number" required min={0} max={10000} value={amounts[p.sku]} onChange={e=>setAmounts({...amounts,[p.sku]:Number(e.target.value)})}/></label>)}
    <label>Internal note<input maxLength={300} value={note} onChange={e=>setNote(e.target.value)}/></label>
    <div className="valuation">Estimated cost<strong>{money(selected.reduce((s,p)=>s+p.cost*amounts[p.sku],0))}</strong></div>
    <div className="actions"><button type="button" disabled={busy||!lines.length} onClick={()=>call("draft_reorder",{lines,note})}>Save draft</button>
     <button className="primary" disabled={busy||!lines.length} type="submit">Request approval</button></div>
    <small>Internal request only. No message is sent to the supplier.</small>
   </form>:<p>No products are available.</p>)}
  {view==="purchase"&&(!orders.length?<p>No purchase orders yet.</p>:orders.map(o=><section key={o.poId}>
   <div className="actions"><strong>{o.supplier}</strong><b className={o.status==="pending"?"low":"ok"}>{o.status}</b></div><details><summary>Order {o.poId.slice(0,8)}</summary><small>{o.poId}</small></details>
   {o.lines.map(l=><div className="entry" key={l.sku}><span>{products.find(p=>p.sku===l.sku)?.name??l.sku}<small>{l.sku} · {l.quantity} at {money(l.price)}</small></span><strong>{money(l.quantity*l.price)}</strong></div>)}
   <div className="valuation">Total <strong>{money(o.lines.reduce((s,l)=>s+l.price*l.quantity,0))}</strong></div>
   {o.note&&<p>Internal note · {o.note}</p>}{(o.status==="pending"||o.status==="approved")&&<small>Ask a manager in chat to {o.status==="pending"?"approve":"receive"} this order.</small>}
  </section>))}
  <div role="status">{busy?"Checking with Stockroom…":message}</div>
 </article>
}
