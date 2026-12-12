import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerNotePrompt, registerNoteResources } from "./note-primitives";
import { NotesStore } from "./notes-store";
import { registerNotesTools } from "./notes-tools";

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });
  const store = new NotesStore(env.NOTES);
  registerNotesTools(server, store, () => handler.notify.resourcesChanged());
  registerNoteResources(server, store);
  registerNotePrompt(server);
  return server;
}, { route: "/mcp" });

export default {
  fetch(request: Request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
