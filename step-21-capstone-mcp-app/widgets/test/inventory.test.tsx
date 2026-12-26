import {render,screen,fireEvent} from "@testing-library/react";
import {it,expect,vi} from "vitest";
import {Inventory} from "../src/inventory";
const p={sku:"TEA",name:"Tea",supplier:"WEST",cost:2500,reorder:6,target:10,onHand:3,incoming:0};
const props={currency:"PKR",draft:null,products:[p,{...p,name:"Rice",sku:"RICE",incoming:3}],orders:[],app:{callServerTool:vi.fn()}};
it("uses the same strict shortage rule in tiles and table",()=>{
 render(<Inventory {...props} view="overview"/>);
 expect(screen.getByText("1 SKU")).toBeVisible();
 fireEvent.click(screen.getByText("Needs reorder"));expect(screen.queryByText("Rice")).toBeNull();
 expect(screen.getByText("Tea")).toBeVisible();
});
it("does not claim success on failure",async()=>{
 props.app.callServerTool.mockRejectedValueOnce(Error());
 render(<Inventory {...props} view="reorder"/>);fireEvent.click(screen.getByText("Request approval"));
 expect(await screen.findByText(/Could not verify/)).toBeVisible();expect(screen.queryByText(/Order recorded/)).toBeNull();
});

import {Demo} from "../src/demo";

it("loads the saved supplier and quantities from the server when entering reorder",async()=>{
 const app={callServerTool:vi.fn().mockResolvedValue({structuredContent:{
  view:"reorder",currency:"PKR",orders:[],products:[p,{...p,sku:"OIL",name:"Oil",supplier:"EAST"}],
  draft:{lines:[{sku:"OIL",quantity:17}],note:"Friday"}
 }})};
 render(<Inventory {...props} app={app} view="overview"/>);
 fireEvent.click(screen.getByText(/Prepare reorder/));
 expect(await screen.findByLabelText("OIL quantity")).toHaveValue(17);
 expect(screen.getByLabelText("Internal note")).toHaveValue("Friday");
});

it("walks through pending, approved and received in the isolated sample",async()=>{
 render(<Demo/>);
 fireEvent.click(screen.getByText(/Prepare reorder/));
 expect(await screen.findByLabelText("TEA quantity")).toHaveValue(32);
 expect(screen.getByLabelText("RICE quantity")).toHaveValue(18);
 expect(screen.getByText(/53,260/)).toBeVisible();
 fireEvent.click(screen.getByText("Request approval"));
 await screen.findByText("pending");
 fireEvent.click(screen.getByText("Overview"));
 expect(await screen.findByText("50")).toBeVisible();
 expect(screen.getByText("36")).toBeVisible();
 fireEvent.click(screen.getByText("Review orders"));
 fireEvent.click(screen.getByText("Simulate approval"));
 expect(screen.getByText("approved")).toBeVisible();
 fireEvent.click(screen.getByText("Simulate receipt"));
 expect(screen.getByText("86")).toBeVisible();
 expect(screen.getByText("0 SKUs")).toBeVisible();
 expect(screen.queryByText("Simulate receipt")).toBeNull();
 fireEvent.click(screen.getByText("Reset"));
 expect(screen.getByText("2 SKUs")).toBeVisible();
});

it("names the products on an order and falls back to the code",()=>{
 const poId="2b1783fc-5f95-4625-8f5f-f41ee6106b10";
 const orders=[{poId,supplier:"WEST",status:"pending" as const,note:"",lines:[{sku:"TEA",quantity:4,price:2500},{sku:"GONE",quantity:1,price:100}]}];
 render(<Inventory {...props} orders={orders} view="purchase"/>);
 expect(screen.getByText("Tea")).toBeVisible();expect(screen.getByText("GONE")).toBeVisible();
 expect(screen.getByText("Order 2b1783fc")).toBeVisible();expect(screen.getByText(poId)).toBeInTheDocument();
});
