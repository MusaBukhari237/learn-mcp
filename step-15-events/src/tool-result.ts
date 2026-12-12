export const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export function toolError(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

export function toolResult<T extends Record<string, unknown>>(data: T, summary: string) {
  return {
    structuredContent: data,
    content: [
      { type: "text" as const, text: summary },
      { type: "text" as const, text: JSON.stringify(data) },
    ],
  };
}

export async function recover<T>(work: () => Promise<T>, message: string) {
  try {
    return await work();
  } catch {
    console.warn("Stockroom data operation failed.");
    return toolError(message);
  }
}

/** For tools that feed a widget: structured data for the screen, a one-line summary, and the same facts as readable text. */
export function widgetResult<T extends Record<string, unknown>>(data: T, summary: string, text: string) {
  return {
    structuredContent: data,
    content: [
      { type: "text" as const, text: summary },
      { type: "text" as const, text },
    ],
  };
}
