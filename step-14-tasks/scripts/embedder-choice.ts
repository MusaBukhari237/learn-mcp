import { deterministicEmbedder, restEmbedder, type Embedder } from "../src/embedder.ts";

/** The deterministic embedder for offline runs, or bge-m3 through Cloudflare's REST API. */
export function chooseEmbedder(useTest: boolean, env: NodeJS.ProcessEnv = process.env): Embedder {
  if (useTest) return deterministicEmbedder;
  // Named WORKERS_AI_* on purpose: cf reads CLOUDFLARE_API_TOKEN and would use it for deploys too.
  const token = env.WORKERS_AI_API_TOKEN;
  const account = env.WORKERS_AI_ACCOUNT_ID;
  if (!token || !account) throw new Error("Set WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID in an ignored .env file (or use the test embedder).");
  return restEmbedder(account, token);
}
