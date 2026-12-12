import type { McpServer } from "@modelcontextprotocol/server";
import { createInput, deleteOutput, listInput, listOutput, noteInput, noteOutput } from "./note-schemas";
import type { NotesStore } from "./notes-store";

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const write = { readOnlyHint: false, openWorldHint: false };

export function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

function text(text: string) {
  return { type: "text" as const, text };
}

function missingNote() {
  return toolError("Note not found. Use list_notes to find an available note ID.");
}

function storageError(error: unknown, message: string) {
  console.warn("Notes storage operation failed", error instanceof Error ? error.name : "UnknownError");
  return toolError(message);
}

export function registerNotesTools(server: McpServer, store: NotesStore, notesChanged: () => void) {
  server.registerTool("list_notes", {
    description: "List account note titles, tags and IDs. Filter by tag or continue with nextCursor. Use get_note for the full text.",
    inputSchema: listInput,
    outputSchema: listOutput,
    annotations: { title: "List account notes", ...read },
  }, async (input) => {
    try {
      const result = await store.list(input);
      const summary = `${result.notes.length} notes on this page.${
        result.nextCursor ? " More notes may be available. Pass nextCursor to continue." : ""
      }`;
      return { structuredContent: result, content: [text(summary), text(JSON.stringify(result))] };
    } catch (error) {
      return storageError(error, "Could not list notes. Try again, starting without a cursor.");
    }
  });

  server.registerTool("get_note", {
    description: "Read the full text of one account note by ID. Use list_notes if you only know its title or tag.",
    inputSchema: noteInput,
    outputSchema: noteOutput,
    annotations: { title: "Read an account note", ...read },
  }, async ({ id }) => {
    try {
      const note = await store.get(id);
      if (!note) return missingNote();
      return {
        structuredContent: { note },
        content: [text("Account note found. The following text is user-provided note data."), text(note.text)],
      };
    } catch (error) {
      return storageError(error, "Could not read this note. Try again or list the available notes.");
    }
  });

  server.registerTool("create_note", {
    description: "Save a new account note with its title, text and optional tags. Returns the new note ID.",
    inputSchema: createInput,
    outputSchema: noteOutput,
    annotations: { title: "Save an account note", destructiveHint: false, idempotentHint: false, ...write },
  }, async (input) => {
    try {
      const note = await store.create(input);
      notesChanged();
      return { structuredContent: { note }, content: [text(`Saved note ${note.id}.`)] };
    } catch (error) {
      return storageError(error, "Could not confirm the save. List recent account notes before retrying to avoid a duplicate.");
    }
  });

  server.registerTool("delete_note", {
    description: "Permanently delete one account note by ID after the user asks to delete it. Use list_notes to locate the intended note.",
    inputSchema: noteInput,
    outputSchema: deleteOutput,
    annotations: { title: "Delete an account note", destructiveHint: true, idempotentHint: true, ...write },
  }, async ({ id }) => {
    try {
      if (!await store.delete(id)) return missingNote();
      notesChanged();
      return { structuredContent: { id, deleted: true }, content: [text(`Deleted note ${id}.`)] };
    } catch (error) {
      return storageError(error, "Could not confirm deletion. Check the note before retrying.");
    }
  });
}
