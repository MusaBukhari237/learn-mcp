import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CompanySql } from "./db";
import { answerQuestion, compareDesigns, comparisonSchema, metrics, questionInput, questions } from "./sales";
import { salesSchema } from "./sales-schema";
import { read, recover, toolResult } from "./tool-result";

export function registerSalesTools(server: McpServer, withCompany: CompanySql) {
  server.registerTool("describe_schema", {
    description: "Describe the sales tables, their columns and the company-scoped keys. Use this to explain how orders join to customers and products.",
    inputSchema: z.strictObject({}),
    outputSchema: z.object({ tables: z.array(z.object({
      name: z.string(), columns: z.array(z.string()), primaryKey: z.array(z.string()), foreignKeys: z.array(z.string()),
    })) }),
    annotations: read,
  }, async () => toolResult({ tables: salesSchema }, "Here is the Stockroom sales schema."));

  server.registerTool("answer_business_question", {
    description: "Answer a predefined business question for your connected company. Optionally bound the dates. Monetary values are in cents and results are capped at twenty rows.",
    inputSchema: questionInput,
    outputSchema: z.object({
      question: z.enum(questions), unit: z.enum(["orders", "units", "cents"]), rows: metrics,
    }),
    annotations: read,
  }, (input) => recover(async () => {
    const data = await withCompany((sql, orgId) => answerQuestion(sql, orgId, input));
    return toolResult(data, `${data.rows.length} result rows in ${data.unit}.`, { untrusted: ["rows[].label"] });
  }, "Could not answer the question. Try again."));

  server.registerTool("compare_designs", {
    description: "Compare order revenue in cents by customer city in your company's raw spreadsheet and normalized schema. Use this to explain conflicting cities and bundled spreadsheet cells.",
    inputSchema: z.strictObject({}),
    outputSchema: comparisonSchema,
    annotations: read,
  }, () => recover(async () => {
    const data = await withCompany(compareDesigns);
    return toolResult(data, `${data.conflictingCities.length} customers with conflicting source cities.`);
  }, "Could not compare the sales designs. Try again."));
}
