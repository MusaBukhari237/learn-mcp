import {render,screen,fireEvent} from "@testing-library/react";
import {it,expect,vi} from "vitest";
import {Inventory} from "../src/inventory";
const p={sku:"TEA",name:"Tea",supplier:"WEST",cost:2500,reorder:6,target:10,onHand:3,incoming:0};
const props={currency:"PKR",draft:null,products:[p,{...p,name:"Rice",sku:"RICE",incoming:3}],orders:[],app:{callServerTool:vi.fn()}};
it("uses the same strict shortage rule in tiles and table",()=>{
 render(<Inventory {...props} view="overview"/>);
 expect(screen.getByText("1 SKUs")).toBeVisible();
 fireEvent.click(screen.getByText("Needs reorder"));expect(screen.queryByText("Rice")).toBeNull();
 expect(screen.getByText("Tea")).toBeVisible();
});
it("does not claim success on failure",async()=>{
 props.app.callServerTool.mockRejectedValueOnce(Error());
 render(<Inventory {...props} view="reorder"/>);fireEvent.click(screen.getByText("Request approval"));
 expect(await screen.findByText(/Could not verify/)).toBeVisible();expect(screen.queryByText(/Order recorded/)).toBeNull();
});
