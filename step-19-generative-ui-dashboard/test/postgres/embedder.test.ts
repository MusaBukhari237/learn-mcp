import { describe, expect, it } from "vitest";
import {
  assertVectors, bgeM3Thresholds, deterministicEmbedder, deterministicVector, dimensions, embedderFor, restEmbedder, toVector, workersAiEmbedder,
} from "../../src/embedder";
import { parsePolicyFile, splitRules } from "../../src/policies";

const cosine = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * b[index], 0);
const vectorOf = (value = 0.1) => Array.from({ length: dimensions }, () => value);

describe("embeddings", () => {
  it("fails loudly unless every vector has exactly 1,024 finite numbers", () => {
    expect(assertVectors([vectorOf()], 1)).toHaveLength(1);
    expect(() => assertVectors([vectorOf().slice(1)], 1)).toThrow(/1024 numbers/);
    expect(() => assertVectors([[...vectorOf(), 0.5]], 1)).toThrow(/1024 numbers/);
    expect(() => assertVectors([vectorOf(Number.NaN)], 1)).toThrow(/1024 numbers/);
    expect(() => assertVectors([vectorOf()], 2)).toThrow(/1 vectors for 2 texts/);
    expect(() => assertVectors(undefined, 1)).toThrow();
  });

  it("calls the Workers AI model with batches of text and checks what comes back", async () => {
    const calls: Array<{ model: string; input: { text: string[] } }> = [];
    const ai = { run: async (model: string, input: unknown) => {
      const typed = input as { text: string[] };
      calls.push({ model, input: typed });
      return { shape: [typed.text.length, dimensions], data: typed.text.map(() => vectorOf()) };
    } };
    const texts = Array.from({ length: 120 }, (_, index) => `rule ${index}`);
    expect(await workersAiEmbedder(ai).embed(texts)).toHaveLength(120);
    expect(calls.map((call) => call.model)).toEqual(Array(3).fill("@cf/baai/bge-m3"));
    expect(calls.map((call) => call.input.text.length)).toEqual([50, 50, 20]);
    const wrong = { run: async () => ({ data: [vectorOf().slice(0, 768)] }) };
    await expect(workersAiEmbedder(wrong).embed(["a"])).rejects.toThrow(/1024/);
  });

  it("reaches the same model through the REST API with a bearer token, and reports a failure without the token", async () => {
    let seen: { url: string; auth: string | null } | undefined;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return Response.json({ result: { data: [vectorOf()] } });
    }) as unknown as typeof fetch;
    await restEmbedder("account-1", "token-not-real", fetcher).embed(["hello"]);
    expect(seen).toEqual({ url: "https://api.cloudflare.com/client/v4/accounts/account-1/ai/run/@cf/baai/bge-m3", auth: "Bearer token-not-real" });
    const failing = (async () => new Response("denied", { status: 403 })) as unknown as typeof fetch;
    await expect(restEmbedder("a", "t", failing).embed(["x"])).rejects.toThrow("Workers AI answered 403.");
  });

  it("formats a vector for the database", () => {
    expect(toVector([0.5, 1, -2])).toBe("[0.5,1,-2]");
  });

  it("uses the test embedder only when the environment says so", () => {
    expect(embedderFor({ EMBEDDER: "test" })).toBe(deterministicEmbedder);
    expect(embedderFor({ AI: { run: async () => ({}) } }).name).toBe("@cf/baai/bge-m3");
    expect(embedderFor({ AI: { run: async () => ({}) }, EMBEDDER: "production" }).name).toBe("@cf/baai/bge-m3");
    expect(() => embedderFor({})).toThrow(/AI binding/);
    expect(bgeM3Thresholds.policy).toBeGreaterThan(deterministicEmbedder.thresholds.policy);
  });
});

describe("the deterministic test embedder", () => {
  it("gives the same 1,024 unit-length numbers for the same text, every time", async () => {
    const [a, b] = await deterministicEmbedder.embed(["Returns within 30 days", "Returns within 30 days"]);
    expect(a).toEqual(b);
    expect(a).toHaveLength(dimensions);
    expect(cosine(a, a)).toBeCloseTo(1, 10);
    expect(deterministicVector("")).toHaveLength(dimensions);
  });

  it("puts texts that share meaning-bearing words closer than unrelated ones", () => {
    const question = deterministicVector("Can a customer send back opened goods?");
    expect(cosine(question, deterministicVector("Opened goods cannot be returned."))).toBeGreaterThan(cosine(question, deterministicVector("Invoices are paid within 30 days.")));
  });
});

describe("splitting documents into one passage per rule", () => {
  it("splits numbered rules, joins wrapped lines and numbers each rule by position", () => {
    expect(splitRules("1. First rule\n   continues here.\n2) Second rule\n3. Third")).toEqual([
      { line: 1, content: "First rule continues here." }, { line: 2, content: "Second rule" }, { line: 3, content: "Third" },
    ]);
  });

  it("accepts bullets, and falls back to blank-line paragraphs", () => {
    expect(splitRules("- One\n- Two")).toHaveLength(2);
    expect(splitRules("First paragraph.\n\nSecond paragraph.").map((rule) => rule.content)).toEqual(["First paragraph.", "Second paragraph."]);
  });

  it("reads a file of several documents, each with its own heading and slug", () => {
    const documents = parsePolicyFile("# Returns policy\n\n1. A.\n2. B.\n\n# Credit terms\n\n1. C.\n");
    expect(documents.map((document) => [document.documentId, document.title, document.rules.length])).toEqual([["returns-policy", "Returns policy", 2], ["credit-terms", "Credit terms", 1]]);
  });
});
