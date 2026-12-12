import { z } from "zod";

// Illustrative only. The Worker never imports or registers this tool.
export const poorTool = {
  name: "do_it",
  inputSchema: z.object({ data: z.unknown() }),
};
