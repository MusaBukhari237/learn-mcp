import type { z } from "zod";
import { note, noteSummary, type createInput, type listInput } from "./note-schemas";

export class NotesStore {
  constructor(private readonly kv: KVNamespace, private readonly prefix: string) {}

  async list({ cursor, limit, tag }: z.output<typeof listInput>) {
    const page = await this.kv.list({ prefix: this.prefix, cursor, limit });
    const keys = page.keys.map(({ name }) => name).filter((name) => name.startsWith(this.prefix));
    // A note may disappear after listing its key. Skip it if the body is no longer visible.
    const stored = keys.length === 0 ? [] : [...(await this.kv.get(keys, "json")).values()];
    const notes = stored.filter((value) => value !== null).map((value) => noteSummary.parse(value))
      .filter((summary) => tag === undefined || summary.tags.includes(tag));
    return { notes, nextCursor: page.list_complete ? null : page.cursor };
  }

  async get(id: string) {
    const stored = await this.kv.get(this.prefix + id, "json");
    return stored === null ? null : note.parse(stored);
  }

  async create(input: z.output<typeof createInput>) {
    const saved = note.parse({
      ...input,
      tags: [...new Set(input.tags)],
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    });
    await this.kv.put(this.prefix + saved.id, JSON.stringify(saved));
    return saved;
  }

  async delete(id: string) {
    const key = this.prefix + id;
    if (await this.kv.get(key) === null) return false;
    await this.kv.delete(key);
    return true;
  }
}
