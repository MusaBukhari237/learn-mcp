import { untrustedMetaKey, untrustedNote } from "./untrusted";

export const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export function toolError(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

/** Which fields of a result hold text that people typed (names, notes, policies). They are marked so the model treats them as data. */
export interface ResultOptions {
  untrusted?: readonly string[];
}

function marked(options: ResultOptions | undefined) {
  const fields = options?.untrusted ?? [];
  return fields.length === 0 ? null : { note: untrustedNote(fields), meta: { [untrustedMetaKey]: [...fields] } };
}

export function toolResult<T extends Record<string, unknown>>(data: T, summary: string, options?: ResultOptions) {
  const mark = marked(options);
  return {
    structuredContent: data,
    content: [
      { type: "text" as const, text: summary },
      { type: "text" as const, text: JSON.stringify(data) },
      ...(mark ? [{ type: "text" as const, text: mark.note }] : []),
    ],
    ...(mark ? { _meta: mark.meta } : {}),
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
export function widgetResult<T extends Record<string, unknown>>(data: T, summary: string, text: string, options?: ResultOptions) {
  const mark = marked(options);
  return {
    structuredContent: data,
    content: [
      { type: "text" as const, text: summary },
      { type: "text" as const, text: mark ? `${text}\n${mark.note}` : text },
    ],
    ...(mark ? { _meta: mark.meta } : {}),
  };
}
