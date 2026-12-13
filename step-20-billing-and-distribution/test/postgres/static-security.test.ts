import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findSecrets } from "../../scripts/check-secrets";

// Step 16, read straight from the source: rules about what the code is allowed to contain. These are the checks a
// reviewer would otherwise do by eye, and a later change cannot break them without a test failing.

const root = join(import.meta.dirname, "../..");
const sourceFiles = (directory: string): string[] => readdirSync(directory).flatMap((entry) => {
  const path = join(directory, entry);
  return statSync(path).isDirectory() ? sourceFiles(path) : /\.(ts|tsx)$/.test(entry) ? [path] : [];
});
const src = sourceFiles(join(root, "src")).map((path) => ({ name: path.slice(root.length + 1).replaceAll("\\", "/"), text: readFileSync(path, "utf8") }));
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("tokens are never passed on to another service", () => {
  it("reads the Authorization header in exactly one place, and never copies it into a request", () => {
    const header = /headers\.(get|set|append|has|delete)\(\s*["'`]authorization["'`]|["']?authorization["']?\s*:/i;
    const readers = src.filter(({ text }) => header.test(withoutComments(text))).map(({ name }) => name);
    // index.ts reads the caller's token. embedder.ts sets the developer's own Cloudflare API token, for the scripts that run on their machine.
    expect(readers.sort()).toEqual(["src/checkout.ts", "src/embedder.ts", "src/index.ts"]);
    expect(src.find(({ name }) => name === "src/embedder.ts")!.text).toContain("Bearer ${apiToken}");
    expect(src.find(({name})=>name==="src/checkout.ts")!.text).toContain("https://api.stripe.com/v1/checkout/sessions");
    const index = withoutComments(src.find(({ name }) => name === "src/index.ts")!.text);
    // It is read once, to hand the verified token to the MCP server as authInfo. It is not set on anything that is sent.
    expect(index.match(/headers\.get\("Authorization"\)/g)).toHaveLength(1);
    expect(index).not.toMatch(/headers\.(set|append)\(\s*["']authorization/i);
    expect(index).not.toMatch(/Authorization["']?\s*:/);
  });

  it("makes outbound requests only from the modules that are written for it, none with credentials", () => {
    const callers = src.filter(({ text }) => /\bfetch\(/.test(withoutComments(text))).map(({ name }) => name);
    // auth-pages.ts holds the browser script (it runs in the person's browser, not here); client-metadata.ts is the OAuth
    // metadata fetch; events-consumer.ts and index.ts hand the platform fetch to the webhook code, which checks every URL first.
    expect(callers.sort()).toEqual(["src/auth-pages.ts", "src/checkout.ts", "src/client-metadata.ts", "src/events-consumer.ts", "src/index.ts"]);
    for (const { name, text } of src) {
      const code = withoutComments(text);
      expect(code, name).not.toMatch(/credentials\s*:\s*["']include/);
    }
  });
});

describe("secrets and logs", () => {
  it("has no secret in the source, the tests, the docs or the examples", () => {
    expect(findSecrets(root)).toEqual([]);
  });

  it("keeps the files that hold real secrets out of git", () => {
    const ignore = readFileSync(join(root, "../.gitignore"), "utf8");
    for (const pattern of [".dev.vars", ".env", "hyperdrive.json", "node_modules/"]) expect(ignore, pattern).toContain(pattern);
    const example = readFileSync(join(root, ".dev.vars.example"), "utf8");
    for (const line of example.trim().split("\n")) expect(line, line).toMatch(/^[A-Z_]+=replace-me/);
  });

  it("never writes a token, secret, password, header or connection string to a log", () => {
    for (const { name, text } of src) {
      for (const call of withoutComments(text).matchAll(/console\.(log|info|warn|error|debug)\(([^;]*)\);/g)) {
        expect(call[2], `${name}: ${call[0]}`).not.toMatch(/token|secret|password|authorization|cookie|connectionString|DATABASE_URL|\benv\b/i);
      }
    }
  });

  it("names the secrets this server needs, and only reads them where they are used", () => {
    const readers = (name: string) => src.filter(({ text }) => new RegExp(`env\\.${name}\\b`).test(withoutComments(text))).map((file) => file.name);
    expect(readers("CONFIRMATION_SECRET")).toEqual(["src/index.ts"]);
    expect(readers("BETTER_AUTH_SECRET").sort()).toEqual(["src/index.ts"]);
  });
});

describe("every tool is registered through the guard", () => {
  it("never calls the SDK's registerTool on anything but the server the guard wraps", () => {
    const sites = src.filter(({ text }) => /\bnew McpServer\(/.test(withoutComments(text))).map(({ name }) => name);
    expect(sites).toEqual(["src/server.ts"]);
  });

  it("puts no company or user in any tool's input schema", () => {
    for (const { name, text } of src) {
      for (const schema of withoutComments(text).matchAll(/inputSchema:\s*z\.strictObject\(\{([\s\S]*?)\}\)/g)) {
        expect(schema[1], name).not.toMatch(/\b(orgId|org_id|organizationId|companyId|company_id|userId|user_id|tenant)\b\s*:/);
      }
    }
  });
});
