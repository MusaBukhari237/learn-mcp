// Turning text into the list of numbers that search by meaning compares.
// The question and the passages must use the same model, or their numbers are not comparable.

export const embeddingModel = "@cf/baai/bge-m3";
export const dimensions = 1024;

/** The lowest similarity each search accepts. They belong to the model: every model spreads its scores differently. */
export interface Thresholds { policy: number; product: number }

export interface Embedder {
  readonly name: string;
  readonly thresholds: Thresholds;
  embed(texts: string[]): Promise<number[][]>;
}

/** Fails loudly unless there is one vector per text and every vector has exactly 1,024 finite numbers. */
export function assertVectors(vectors: unknown, count: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== count) {
    throw new Error(`The embedding model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${count} texts.`);
  }
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== dimensions || !vector.every((value) => Number.isFinite(value))) {
      throw new Error(`Every embedding must be ${dimensions} numbers; got ${Array.isArray(vector) ? vector.length : typeof vector}.`);
    }
  }
  return vectors as number[][];
}

/** The text of a database `vector` literal, e.g. [0.1,0.2,...]. */
export function toVector(vector: number[]) {
  return `[${vector.join(",")}]`;
}

const batchSize = 50;

// bge-m3: a starting point from the way its scores usually spread (related text well above 0.5),
// NOT measured on these policies. Run `npm run eval:retrieval:real` and tune it (see NOTES.md).
export const bgeM3Thresholds: Thresholds = { policy: 0.5, product: 0.45 };

/** The Workers AI binding (`env.AI`). Used by the deployed Worker. */
export function workersAiEmbedder(ai: { run(model: string, input: unknown): Promise<unknown> }): Embedder {
  return {
    name: embeddingModel,
    thresholds: bgeM3Thresholds,
    async embed(texts) {
      const out: number[][] = [];
      for (let start = 0; start < texts.length; start += batchSize) {
        const batch = texts.slice(start, start + batchSize);
        const result = await ai.run(embeddingModel, { text: batch }) as { data?: unknown };
        out.push(...assertVectors(result?.data, batch.length));
      }
      return out;
    },
  };
}

/** The same model through Cloudflare's REST API, for scripts that run on a developer's machine. */
export function restEmbedder(accountId: string, apiToken: string, fetcher: typeof fetch = fetch): Embedder {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${embeddingModel}`;
  return workersAiEmbedder({
    async run(_model, input) {
      const response = await fetcher(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) throw new Error(`Workers AI answered ${response.status}.`);
      const body = await response.json() as { result?: unknown };
      return body.result;
    },
  });
}

// ---- Deterministic test embedder -------------------------------------------------------------
// For unit tests and CI: no network, no account, the same numbers every time. It hashes words into
// 1,024 buckets, so texts that share words (after a little stemming and a small synonym list) get
// similar vectors. It tests our SQL, threshold and abstaining, not the quality of bge-m3.

const stop = new Set(["a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for", "from", "i", "if", "in", "is",
  "it", "me", "my", "of", "on", "or", "our", "that", "the", "their", "there", "this", "to", "we", "what", "when", "with", "you", "your",
  "any", "get", "give", "how", "much", "must", "may", "than", "then", "which", "who", "will", "would", "should", "up", "per"]);

const synonyms: Record<string, string> = {
  refund: "return", refunds: "return", send: "return", sent: "return", exchange: "return", exchanged: "return", returned: "return",
  returns: "return", back: "return", opened: "open", open: "open", unopened: "sealed", sealed: "sealed",
  discounts: "discount", cheaper: "discount", rebate: "discount", markdown: "discount", off: "discount", percent: "percent",
  pay: "payment", paying: "payment", invoice: "payment", invoices: "payment", terms: "payment", credit: "payment", due: "payment",
  net: "payment", days: "day", late: "late", overdue: "late",
  cold: "cold", fridge: "cold", refrigerated: "cold", chilled: "cold", vaccines: "cold", vaccine: "cold", cooling: "cold",
  storage: "cold", keep: "cold", keeping: "cold",
  client: "customer", clients: "customer", customers: "customer", buyer: "customer", buyers: "customer", newcomer: "new",
  manager: "approval", approve: "approval", approved: "approval", approvals: "approval", sign: "approval", permission: "approval",
};

function stem(word: string) {
  if (synonyms[word]) return synonyms[word];
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function bucket(token: string) {
  let hash = 2166136261; // FNV-1a
  for (let index = 0; index < token.length; index++) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % dimensions;
}

export function deterministicVector(text: string) {
  const vector = new Array<number>(dimensions).fill(0);
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const raw of tokens) {
    if (stop.has(raw)) continue;
    const token = stem(raw);
    vector[bucket(token)] += 1;
    // A little weight on the letter pairs so that "tape" and "taping" are not strangers.
    if (token.length > 3) vector[bucket(token.slice(0, 4))] += 0.25;
  }
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return length === 0 ? vector.map((_, index) => (index === 0 ? 1 : 0)) : vector.map((value) => value / length);
}

export const deterministicEmbedder: Embedder = {
  name: "deterministic-test-embedder",
  // Chosen on evals/retrieval.json: the weakest right answer scores 0.33, the strongest wrong one 0.27.
  thresholds: { policy: 0.3, product: 0.3 },
  async embed(texts) {
    return assertVectors(texts.map(deterministicVector), texts.length);
  },
};

/** The Worker uses Workers AI. Only the test configuration sets EMBEDDER=test; a deployment never does. */
export function embedderFor(env: { AI?: { run(model: string, input: unknown): Promise<unknown> }; EMBEDDER?: string }): Embedder {
  if (env.EMBEDDER === "test") return deterministicEmbedder;
  if (!env.AI) throw new Error("The AI binding is not configured.");
  return workersAiEmbedder(env.AI);
}
