import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// A small secret scanner for this step's folder. It looks at every text file that would be committed (it skips what
// .gitignore skips) for things that look like a real secret: a private key, a bearer token, a signed token, a
// provider key, a database URL with a real-looking password, or a long random string assigned to a secret name.
// Placeholders (replace-me, placeholder, example, not-real, test-) are fine. Run it with `npm run check:secrets`.

const skippedDirectories = new Set(["node_modules", "dist", ".cloudflare", ".wrangler", ".git", "coverage"]);
const skippedFiles = new Set(["package-lock.json"]);
const textExtensions = /\.(ts|tsx|mts|js|mjs|json|md|sql|sh|yml|yaml|toml|example|txt|html|css|svg)$/;
const ignoredNames = /^(\.dev\.vars|\.env)(\..+)?$/;
const keptExamples = /\.(example)$/;

export interface Finding { file: string; line: number; rule: string; sample: string }

const placeholder = /replace-me|placeholder|paste-|example|not-real|not-a-real|test-|xxxx|\*\*\*|<[^>]+>|your-|changeme|\.\.\./i;

const rules: Array<{ name: string; pattern: RegExp; allow?: (match: string, line: string) => boolean }> = [
  { name: "private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "signed token (JWT)", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { name: "bearer token", pattern: /\bBearer [A-Za-z0-9._~+/-]{24,}=*/, allow: (match) => placeholder.test(match) || /\$\{|\+ |\`/.test(match) },
  { name: "provider API key", pattern: /\b(sk-[A-Za-z0-9_-]{20,}|sk_(live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{24,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[abp]-[A-Za-z0-9-]{20,})\b/, allow: (match) => placeholder.test(match) },
  {
    name: "database URL with a password",
    pattern: /postgres(?:ql)?:\/\/[^:@\s/'"`]+:([^@\s'"`]+)@/,
    allow: (match) => placeholder.test(match) || /:(password|owner|pass|secret|stockroom)@/.test(match) || /\$\{|\$[0-9]/.test(match),
  },
  {
    name: "secret-like name set to a long random value",
    pattern: /\b[A-Z0-9_]*(SECRET|TOKEN|API_KEY|PASSWORD|PRIVATE_KEY)[A-Z0-9_]*\s*[=:]\s*["']?[A-Za-z0-9+/=_-]{32,}["']?/,
    allow: (match) => placeholder.test(match),
  },
];

function* walk(directory: string): Generator<string> {
  for (const entry of readdirSync(directory)) {
    if (skippedDirectories.has(entry)) continue;
    const path = join(directory, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) yield* walk(path);
    else if (!skippedFiles.has(entry) && !(ignoredNames.test(entry) && !keptExamples.test(entry)) && textExtensions.test(entry)) yield path;
  }
}

/** Every finding under `root`. A file that is git-ignored (.dev.vars, .env) is not scanned: it never reaches a commit. */
export function findSecrets(root: string): Finding[] {
  const findings: Finding[] = [];
  for (const path of walk(root)) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    lines.forEach((text, index) => {
      if (text.length > 4000) return; // a bundled or minified file is not source
      for (const rule of rules) {
        const match = rule.pattern.exec(text);
        if (match && !rule.allow?.(match[0], text)) {
          findings.push({ file: relative(root, path).split(sep).join("/"), line: index + 1, rule: rule.name, sample: `${match[0].slice(0, 12)}…` });
        }
      }
    });
  }
  return findings;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const found = findSecrets(fileURLToPath(new URL("..", import.meta.url)));
  for (const finding of found) console.error(`${finding.file}:${finding.line}  ${finding.rule}  (${finding.sample})`);
  if (found.length > 0) {
    console.error(`${found.length} possible secret(s). Remove them, rotate anything that was real, and commit placeholders only.`);
    process.exit(1);
  }
  console.log("No secrets found.");
}
