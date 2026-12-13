import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createWorld, harbor, people, ridge, summit, type Person, type World } from "./world";

let world: World;
beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });

const question = "Can I give a new customer a 15% discount on their first order?";

describe("search_sales_policy", () => {
  it("answers each company from its own rule, with the document and line to cite", async () => {
    const harborAnswer = await world.call(people.harborAdmin, "search_sales_policy", { question });
    expect(harborAnswer.data?.abstained).toBe(false);
    expect(harborAnswer.data?.passages[0]).toMatchObject({ document: "discount-policy", title: "Discount policy", line: 3 });
    expect(harborAnswer.data?.passages[0].text).toContain("at most 5% off");

    const ridgeAnswer = await world.call(people.ridgeAdmin, "search_sales_policy", { question });
    expect(ridgeAnswer.data?.passages[0]).toMatchObject({ document: "discount-policy", line: 3 });
    expect(ridgeAnswer.data?.passages[0].text).toContain("up to 15% off");
    expect(ridgeAnswer.data?.passages[0].text).not.toBe(harborAnswer.data?.passages[0].text);
  });

  it("returns at most three passages, best first, each above the threshold", async () => {
    const result = await world.call(people.harborAdmin, "search_sales_policy", { question: "discount approval for customers" });
    const passages = result.data!.passages as Array<{ similarity: number }>;
    expect(passages.length).toBeLessThanOrEqual(3);
    expect(passages.every((passage) => passage.similarity >= 0.3)).toBe(true);
    expect([...passages].sort((a, b) => b.similarity - a.similarity)).toEqual(passages);
  });

  it("abstains, with a message that tells the model not to guess, when nothing is close enough", async () => {
    for (const person of [people.harborAdmin, people.ridgeAdmin]) {
      const result = await world.call(person, "search_sales_policy", { question: "Which forklift licence do the warehouse staff need?" });
      expect(result.data).toMatchObject({ abstained: true, passages: [] });
      expect(result.data?.message).toMatch(/do not guess/i);
    }
  });

  it("never returns another company's passage, even when asked in that company's own words", async () => {
    const worlds: Array<[Person, string]> = [
      [people.harborAdmin, "Summit guides tent hire groups hikers lantern"],
      [people.summitAdmin, "Hospitals and clinics with a signed account agreement pay on net 45 days terms"],
      [people.ridgeAdmin, "Opened sterile items cannot be returned for any reason"],
      [people.harborAdmin, "A discount above 15% needs a written approval from the store director"],
    ];
    const allText = async (org: string) => (await world.databaseOf(org).query<{ content: string }>("SELECT content FROM policy_passages WHERE org_id = $1", [org])).rows.map((row) => row.content);
    for (const [person, text] of worlds) {
      const result = await world.call(person, "search_sales_policy", { question: text });
      expect(result.isError).toBe(false);
      const own = new Set(await allText(person.orgId));
      for (const passage of result.data!.passages as Array<{ text: string }>) expect(own.has(passage.text), passage.text).toBe(true);
    }
  });

  it("keeps the two shared-tier companies apart and finds the dedicated company's own document", async () => {
    const summitAnswer = await world.call(people.summitAdmin, "search_sales_policy", { question: "Do hikers get a discount on tent hire?" });
    expect(summitAnswer.data?.passages[0]).toMatchObject({ document: "hire-policy", line: 1 });
    expect((await world.call(people.harborAdmin, "search_sales_policy", { question: "Do hikers get a discount on tent hire?" })).data?.passages
      .some((passage: { document: string }) => passage.document === "hire-policy")).toBe(false);
  });

  it("rejects an empty, too short or oversized question and any extra field", async () => {
    for (const bad of [{}, { question: "" }, { question: "hi" }, { question: "x".repeat(501) }, { question, orgId: ridge }, { question, limit: 50 }]) {
      expect((await world.call(people.harborAdmin, "search_sales_policy", bad)).isError, JSON.stringify(bad)).toBe(true);
    }
  });

  it("turns a failure of the embedding model into a recoverable error", async () => {
    const original = world.embedder.embed;
    world.embedder.embed = async () => { throw new Error("model down: secret detail"); };
    try {
      const result = await world.call(people.harborAdmin, "search_sales_policy", { question });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("Could not search the policies");
      expect(result.text).not.toContain("secret detail");
    } finally { world.embedder.embed = original; }
  });
});

describe("find_products", () => {
  it("finds a product by meaning, in the company's own catalog only", async () => {
    const result = await world.call(people.harborAdmin, "find_products", { question: "something for keeping vaccines cold" });
    expect(result.data?.products[0]).toMatchObject({ productId: "harbor-cooler", name: expect.any(String) });
    expect(result.text).not.toContain("ridge-");
    const ridgeResult = await world.call(people.ridgeAdmin, "find_products", { question: "something for keeping vaccines cold" });
    expect(ridgeResult.data?.products[0].productId).toBe("ridge-cooler");
    expect(ridgeResult.text).not.toContain("harbor-");
  });

  it("finds a product by its code through search by words, which meaning alone misses", async () => {
    const result = await world.call(people.ridgeAdmin, "find_products", { question: "ridge-cooler" });
    expect(result.data?.products[0]).toMatchObject({ productId: "ridge-cooler", matchedBy: "words" });
    expect((await world.call(people.harborAdmin, "find_products", { question: "ridge-cooler" })).text).not.toContain("ridge-cooler");
    const both = await world.call(people.harborAdmin, "find_products", { question: "harbor-tape" });
    expect(both.data?.products[0]).toMatchObject({ productId: "harbor-tape" });
  });

  it("returns an empty list when nothing is close enough", async () => {
    expect((await world.call(people.harborAdmin, "find_products", { question: "a grand piano for the lobby" })).data).toEqual({ products: [] });
  });

  it("finds the second shared company's product only for that company", async () => {
    expect((await world.call(people.summitAdmin, "find_products", { question: "a lantern to light the camp at night" })).data?.products[0].productId).toBe("summit-lantern");
    expect((await world.call(people.harborAdmin, "find_products", { question: "a lantern to light the camp at night" })).text).not.toContain("summit");
  });
});

describe("add_policy_document", () => {
  const text = "1. Gift cards cannot be exchanged for cash.\n2. A lost gift card is replaced only with the receipt.\n3. Gift cards expire after 12 months.";
  beforeEach(async () => {
    await world.shared.exec("DELETE FROM policy_documents WHERE document_id = 'gift-cards'");
    await world.dedicated.exec("DELETE FROM policy_documents WHERE document_id = 'gift-cards'");
  });

  it("lets an admin add a document, embeds one passage per rule and makes it searchable at once", async () => {
    const added = await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId: "gift-cards", title: "Gift cards", text });
    expect(added.data).toEqual({ documentId: "gift-cards", version: 1, passages: 3 });
    const rows = (await world.shared.query("SELECT line, vector_dims(embedding) AS dims FROM policy_passages WHERE org_id = $1 AND document_id = 'gift-cards' ORDER BY line", [harbor])).rows;
    expect(rows).toEqual([{ line: 1, dims: 1024 }, { line: 2, dims: 1024 }, { line: 3, dims: 1024 }]);
    const found = await world.call(people.harborAdmin, "search_sales_policy", { question: "Do gift cards expire?" });
    expect(found.data?.passages[0]).toMatchObject({ document: "gift-cards", line: 3 });
  });

  it("replaces the previous version of the same document instead of adding to it", async () => {
    await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId: "gift-cards", title: "Gift cards", text });
    const second = await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId: "gift-cards", title: "Gift cards v2", text: "1. Gift cards never expire." });
    expect(second.data).toEqual({ documentId: "gift-cards", version: 2, passages: 1 });
    expect((await world.shared.query("SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1 AND document_id = 'gift-cards'", [harbor])).rows).toEqual([{ n: 1 }]);
  });

  it("refuses a regular member and changes nothing", async () => {
    const result = await world.confirmedCall(people.harborMember, "add_policy_document", { documentId: "gift-cards", title: "Gift cards", text });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("403 Forbidden");
    expect((await world.shared.query("SELECT 1 FROM policy_documents WHERE document_id = 'gift-cards'")).rows).toEqual([]);
  });

  it("refuses a document with no rules, too many rules, or a rule that is too long, with a clear message", async () => {
    const tooMany = Array.from({ length: 51 }, (_, index) => `${index + 1}. Rule number ${index + 1}.`).join("\n");
    const tooLong = `1. ${"long ".repeat(250)}`;
    for (const [bad, message] of [["   \n\n  ", /no rules/], [tooMany, /at most 50 rules/], [tooLong, /longer than 1000/]] as const) {
      const result = await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId: "gift-cards", title: "Gift cards", text: bad });
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(message);
    }
    const huge = await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId: "gift-cards", title: "x", text: "1. a\n".repeat(10_000) });
    expect(huge.isError).toBe(true);
    expect((await world.shared.query("SELECT 1 FROM policy_documents WHERE document_id = 'gift-cards'")).rows).toEqual([]);
  });

  it("rejects a bad document ID", async () => {
    for (const documentId of ["Gift Cards", "../x", "", "a".repeat(65)]) {
      expect((await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId, title: "t", text })).isError, documentId).toBe(true);
    }
  });

  it("writes a document with the same ID for two companies without touching the other's", async () => {
    await world.confirmedCall(people.ridgeAdmin, "add_policy_document", { documentId: "gift-cards", title: "Ridge gift cards", text: "1. Ridge gift cards work in every store." });
    await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId: "gift-cards", title: "Harbor gift cards", text });
    expect((await world.dedicated.query("SELECT title FROM policy_documents WHERE document_id = 'gift-cards'")).rows).toEqual([{ title: "Ridge gift cards" }]);
    expect((await world.shared.query("SELECT title FROM policy_documents WHERE document_id = 'gift-cards'")).rows).toEqual([{ title: "Harbor gift cards" }]);
    await world.confirmedCall(people.summitAdmin, "add_policy_document", { documentId: "gift-cards", title: "Summit gift cards", text: "1. Summit gift cards cover tent hire." });
    expect((await world.shared.query("SELECT org_id, title FROM policy_documents WHERE document_id = 'gift-cards' ORDER BY org_id")).rows)
      .toEqual([{ org_id: harbor, title: "Harbor gift cards" }, { org_id: summit, title: "Summit gift cards" }]);
  });

  it("rolls back the whole replacement when the embedding service fails, keeping the old version", async () => {
    await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId: "gift-cards", title: "Gift cards", text });
    const original = world.embedder.embed;
    world.embedder.embed = async () => { throw new Error("down"); };
    try {
      const result = await world.confirmedCall(people.harborAdmin, "add_policy_document", { documentId: "gift-cards", title: "Gift cards v2", text: "1. Changed." });
      expect(result.isError).toBe(true);
    } finally { world.embedder.embed = original; }
    expect((await world.shared.query("SELECT version FROM policy_documents WHERE document_id = 'gift-cards'")).rows).toEqual([{ version: 1 }]);
    expect((await world.shared.query("SELECT count(*)::int AS n FROM policy_passages WHERE document_id = 'gift-cards'")).rows).toEqual([{ n: 3 }]);
  });
});
