import { z } from "zod";

export const noteId = z.uuid().describe("The note ID returned by list_notes or create_note.");
export const tagName = z.string().trim().min(1).max(30).regex(/^[a-z0-9][a-z0-9-]*$/)
  .describe("A lowercase tag, such as follow-up or pricing.");

export const noteSummary = z.object({
  id: noteId,
  title: z.string().trim().min(1).max(100).describe("A short title for the account note."),
  tags: z.array(tagName).max(8).describe("Up to eight lowercase tags."),
  createdAt: z.iso.datetime(),
});

export const note = noteSummary.extend({
  text: z.string().trim().min(1).max(2_000).describe("The account note text."),
});

export const createInput = note.pick({ title: true, text: true, tags: true }).strict().extend({
  tags: note.shape.tags.default([]),
});

export const listInput = z.strictObject({
  tag: tagName.optional(),
  limit: z.number().int().min(1).max(25).default(10).describe("Maximum notes scanned per page."),
  cursor: z.string().min(1).max(1024).optional().describe("The nextCursor from the prior page."),
});

export const noteInput = z.strictObject({ id: noteId });
export const noteOutput = z.object({ note });
export const listOutput = z.object({
  notes: z.array(noteSummary),
  nextCursor: z.string().nullable(),
});
export const deleteOutput = z.object({ id: noteId, deleted: z.literal(true) });
