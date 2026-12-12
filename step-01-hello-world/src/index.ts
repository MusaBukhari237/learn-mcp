import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      description: "Greet a person by name.",
      inputSchema: z.strictObject({
        name: z.string().trim().min(1).max(80).describe("Name of the person to greet."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: {
        title: "Greet a person",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      description: "Show the current time in a named time zone. With no time zone, use UTC.",
      inputSchema: z.strictObject({
        timezone: z.string().trim().min(1).max(100)
          .describe("IANA time zone, such as Asia/Karachi or America/New_York.")
          .optional(),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        instant: z.iso.datetime(),
        localTime: z.string(),
      }),
      annotations: {
        title: "Get the time",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    ({ timezone = "UTC" }) => {
      let formatter: Intl.DateTimeFormat;
      try {
        // Intl accepts raw offsets on some runtimes. This input accepts zone names.
        if (/^[+-]/.test(timezone)) throw new RangeError("Expected a named zone");
        formatter = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "medium",
          timeStyle: "long",
        });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return {
          isError: true,
          content: [{
            type: "text",
            text: "Use an IANA time zone such as Asia/Karachi, or omit timezone for UTC.",
          }],
        };
      }

      const now = new Date();
      const localTime = formatter.format(now);
      const canonicalZone = formatter.resolvedOptions().timeZone;
      return {
        content: [{ type: "text", text: `${localTime} (${canonicalZone})` }],
        structuredContent: { timezone: canonicalZone, instant: now.toISOString(), localTime },
      };
    },
  );

  return server;
}, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
