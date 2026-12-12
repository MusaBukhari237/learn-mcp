import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { NotesStore } from "./notes-store";
import { registerNotesTools } from "./notes-tools";

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });
  registerNotesTools(server, new NotesStore(env.NOTES));
  return server;
}, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
