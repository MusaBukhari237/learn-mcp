import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { McpServer } from "@modelcontextprotocol/server";
import type { CompanySql } from "./db";
import { readPlaybook, renderPlaybookSkill } from "./playbook";
import narrative from "../skills/monthly-sales-review/references/narrative-template.md?raw";
import monthlySalesReview from "../skills/monthly-sales-review/SKILL.md?raw";

// Skills over MCP (io.modelcontextprotocol/skills). The SDK owns the protocol: the skills/list and
// skills/get methods, the skill:// resources, the digests and the paging. This file decides the two
// things the SDK cannot: which skills THIS caller may see, and how long anyone may cache them.
//
//   monthly-sales-review  one shared skill, the same bytes for every company, with no company data in it
//   company-playbook      built per request from the caller's own company's row in Neon
//
// The company is the tenant context's, fixed when the server was built for this request. Nothing a
// client sends (a URI, a cursor) can select another company, because the URI is the same for everyone
// and the content behind it is chosen by the verified token.

export const sharedSkillName = "monthly-sales-review";
export const playbookSkillName = "company-playbook";
const prefix = "stockroom";

interface Served { skill: Skill; files: Map<string, string> }

/** The skills for one company, with digests worked out from the exact bytes served, so a changed playbook is a changed digest. */
async function serve(withCompany: CompanySql): Promise<Served[]> {
  const playbook = await withCompany((sql, orgId) => readPlaybook(sql, orgId));
  const sets: Array<[string, Record<string, string>]> = [
    [sharedSkillName, { "SKILL.md": monthlySalesReview, "references/narrative-template.md": narrative }],
    [playbookSkillName, { "SKILL.md": renderPlaybookSkill(playbook) }],
  ];
  return Promise.all(sets.map(async ([name, files]) => {
    const skill = await skillEntry(`${prefix}/${name}`, files);
    const byUri = new Map(Object.entries(files).map(([path, text]) => [`skill://${prefix}/${name}/${path}`, text]));
    return { skill, files: byUri };
  }));
}

export function skillSource(withCompany: CompanySql): SkillSource {
  return {
    async list() {
      return { skills: (await serve(withCompany)).map(({ skill }) => skill) };
    },
    async get(uri) {
      return (await serve(withCompany)).find(({ skill }) => skill.uri === uri)?.skill;
    },
    async read(uri) {
      for (const { files } of await serve(withCompany)) {
        const text = files.get(uri);
        if (text !== undefined) return { text, mimeType: "text/markdown" };
      }
      return undefined;
    },
  };
}

/**
 * Serves the skills on this request's server. A skill list or skill that depends on the caller is
 * returned with cacheScope "private" (and ttl 0), so no shared cache can hand one company's playbook
 * to another. If the database is unreachable the call fails, rather than listing a playbook that is
 * not there: a missing playbook and an unreadable one are different things.
 */
export function attachSkills(server: McpServer, withCompany: CompanySql) {
  new SkillsExtension({
    source: skillSource(withCompany),
    cacheHint: { ttlMs: 0, cacheScope: "private" },
    onWarning: () => console.warn("Stockroom skill warning."),
  }).attach(server);
}
