import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOrderInput, minorAmount, orderLine } from "./contracts";
import type { Announce } from "./announce";
import type { CompanySql } from "./db";
import { toEnvelope, type TenantContext } from "./tenant";
import { createOrderOnce, customerName, missingReferences, priceDraftLines, UnavailableOrderReference } from "./order-data";
import { read, recover, toolError, toolResult } from "./tool-result";
import type { UserStateClient } from "./user-state-client";
import { draftIdleMs, maxDraftLines, type Draft } from "./user-state-core";

// A draft order built over several messages. The draft lives in the signed-in user's own Durable
// Object (see user-state.ts); the order itself is saved in Neon only when the user submits it.
// None of these tools takes a user or company: the object is named from the verified token.

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);

const draftView = z.object({
  draftId: z.uuid(),
  customerId: z.string().nullable(),
  customerName: z.string().nullable(),
  orderedOn: z.string().nullable(),
  lines: z.array(z.object({
    productId: z.string(), name: z.string().nullable(), quantity: z.number().int(),
    unitCents: minorAmount.nullable(), lineCents: minorAmount.nullable(),
  })).max(maxDraftLines),
  totalCents: minorAmount,
  readyToSubmit: z.boolean(),
  whatIsMissing: z.array(z.string()),
  lastChangedAt: z.string(),
  expiresAt: z.string(),
});
type DraftView = z.infer<typeof draftView>;

export const draftOutput = z.object({ draft: draftView.nullable() });
const submittingMessage = "An earlier submission is being resolved. Retry submit_draft before changing the draft.";

/** The draft with this company's names and current prices. Prices are shown, not stored: the order copies them when it is saved. */
async function viewOf(draft: Draft, withCompany: CompanySql): Promise<DraftView> {
  const { prices, name } = await withCompany(async (sql, orgId) => ({
    prices: await priceDraftLines(sql, orgId, draft.items.map((line) => line.productId)),
    name: draft.customerId ? await customerName(sql, orgId, draft.customerId) : null,
  }));
  let total = 0n;
  const lines = draft.items.map((line) => {
    const price = prices.get(line.productId);
    const lineCents = price ? BigInt(line.quantity) * BigInt(price.unitCents) : null;
    if (lineCents !== null) total += lineCents;
    return {
      productId: line.productId, name: price?.name ?? null, quantity: line.quantity,
      unitCents: price?.unitCents ?? null, lineCents: lineCents?.toString() ?? null,
    };
  });
  const whatIsMissing = [
    ...(draft.customerId ? [] : ["a customer (add_to_draft with customerId)"]),
    ...(draft.items.length ? [] : ["at least one product line (add_to_draft with items)"]),
  ];
  return {
    draftId: draft.draftId, customerId: draft.customerId, customerName: name, orderedOn: draft.orderedOn, lines,
    totalCents: total.toString(), readyToSubmit: whatIsMissing.length === 0, whatIsMissing,
    lastChangedAt: new Date(draft.updatedAt).toISOString(), expiresAt: new Date(draft.updatedAt + draftIdleMs).toISOString(),
  };
}

function summary(view: DraftView | null) {
  if (!view) return "There is no draft order.";
  const next = view.readyToSubmit ? "Ready to submit." : `Still needs ${view.whatIsMissing.join(" and ")}.`;
  return `Draft with ${view.lines.length} line(s), total ${view.totalCents} in the smallest currency unit. ${next}`;
}

const addInput = z.strictObject({
  customerId: id.optional().describe("The customer the order is for. Replaces the one already on the draft."),
  orderedOn: z.iso.date().optional().describe("The order date. Leave it out to use today when the draft is submitted."),
  items: z.array(orderLine).max(maxDraftLines).optional()
    .describe("Products to add. A product already in the draft has its quantity increased."),
}).refine((value) => value.customerId !== undefined || value.orderedOn !== undefined || (value.items?.length ?? 0) > 0,
  "Give a customer, a date or at least one item.");

export function registerDraftTools(server: McpServer, ctx: TenantContext, withCompany: CompanySql, state: UserStateClient, announce: Announce) {
  server.registerTool("add_to_draft", {
    description: `Add to your own draft order, which is kept between messages: set the customer and date, and add product lines. Call it as many times as you need while the user builds the order, then show the draft with view_draft and ask the user to confirm before submit_draft. Unknown customers or products are refused straight away. At most ${maxDraftLines} lines. Nothing is saved as an order until submit_draft.`,
    inputSchema: addInput,
    outputSchema: draftOutput,
    annotations: { title: "Add to draft order", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, (input) => recover(async () => {
    const items = input.items ?? [];
    const check = await withCompany((sql, orgId) => missingReferences(sql, orgId, input.customerId, items.map((line) => line.productId)));
    if (check.customerMissing || check.missingProducts.length) {
      return toolError(`Not changed. ${check.customerMissing ? "That customer is not one of your company's customers. " : ""}${check.missingProducts.length ? `Unknown products: ${check.missingProducts.join(", ")}. ` : ""}Check the IDs (list_orders or open_order_form shows them) and try again.`);
    }
    const result = await state.updateDraft({ customerId: input.customerId, orderedOn: input.orderedOn, add: items });
    if (!result.ok) {
      if (result.reason === "submitting") return toolError(submittingMessage);
      return toolError(result.reason === "too_many_lines"
        ? `Not changed. A draft holds at most ${maxDraftLines} different products. Submit this one, then start another.`
        : "Not changed. A line would go over the limit of 10,000 units. Lower the quantity.");
    }
    const draft = await viewOf(result.draft, withCompany);
    return toolResult({ draft }, summary(draft), { untrusted: ["draft.customerName", "draft.lines[].name"] });
  }, "Could not confirm the draft update. Check view_draft before trying again."));

  server.registerTool("view_draft", {
    description: "Show your own draft order: customer, date, each line with the current catalog price, the total and what is still missing. It changes nothing. Use it before submit_draft, and to pick up where the conversation left off.",
    inputSchema: z.strictObject({}),
    outputSchema: draftOutput,
    annotations: { title: "View draft order", ...read },
  }, () => recover(async () => {
    const draft = await state.getDraft();
    const view = draft ? await viewOf(draft, withCompany) : null;
    return toolResult({ draft: view }, summary(view), { untrusted: ["draft.customerName", "draft.lines[].name"] });
  }, "Could not read the draft. Try again."));

  server.registerTool("clear_draft", {
    description: "Throw away your own draft order. Use it when the user wants to start over. It does not touch orders that were already submitted.",
    inputSchema: z.strictObject({}),
    outputSchema: z.object({ cleared: z.boolean() }),
    annotations: { title: "Clear draft order", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, () => recover(async () => {
    const clearedState = await state.clearDraft();
    if (clearedState === "submitting") return toolError(submittingMessage);
    const cleared = clearedState === "cleared";
    return toolResult({ cleared }, cleared ? "Draft cleared." : "There was no draft to clear.");
  }, "Could not clear the draft. Try again."));

  server.registerTool("submit_draft", {
    description: "Save your own draft as an order for the connected company, at the current catalog prices, and then clear the draft. Only call it after the user has seen view_draft and confirmed. It is safe to call again after an error: the draft saves one order only, however many times it is submitted.",
    inputSchema: z.strictObject({}),
    outputSchema: z.object({
      orderId: z.uuid(), lines: z.number().int().min(1), totalCents: minorAmount,
      alreadySaved: z.boolean().describe("True when an earlier attempt had already saved this order."),
      draftCleared: z.boolean(),
    }),
    annotations: { title: "Submit draft order", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, () => recover(async () => {
    const submission = await state.beginSubmit();
    if (submission.status !== "ready") return toolError(submission.status === "empty"
      ? "There is no draft to submit. Build one with add_to_draft first."
      : "The draft needs a customer and at least one item. Check it with view_draft.");
    const { draft } = submission;
    const input = createOrderInput.safeParse({ customerId: draft.customerId, orderedOn: draft.orderedOn, items: draft.items });
    if (!input.success) {
      await state.finishSubmit(draft.draftId, false);
      return toolError("The draft is not valid. Use view_draft, fix it with add_to_draft or start again with clear_draft.");
    }
    let saved;
    try {
      // The draft ID is the order ID, so a retry finds the order it already saved instead of making another.
      saved = await withCompany((sql, orgId) => createOrderOnce(sql, orgId, draft.draftId, input.data, toEnvelope(ctx)));
    } catch (error) {
      if (error instanceof UnavailableOrderReference) {
        await state.finishSubmit(draft.draftId, false);
        return toolError("A customer or product in the draft is no longer available. Use view_draft and fix the draft.");
      }
      throw error;
    }
    if (!saved.alreadySaved) await announce();
    // The draft is cleared only after the order is saved. If this fails, the order still exists and a retry returns it.
    const draftCleared = await state.finishSubmit(draft.draftId, true).catch(() => false);
    return toolResult({ orderId: saved.orderId, lines: saved.lines, totalCents: saved.totalCents, alreadySaved: saved.alreadySaved, draftCleared },
      saved.alreadySaved ? `Order ${saved.orderId} was already saved.` : `Recorded order ${saved.orderId}.`);
  }, "Could not submit the draft. Nothing was lost: call submit_draft again, and it will not create a second order."));
}
