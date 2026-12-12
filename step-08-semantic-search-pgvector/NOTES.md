# Step 08: Search by meaning with pgvector: answers that cite or abstain — notes

**Live MCP URL:** _not deployed yet — see Deploy below_
**Defence video:** _to be recorded_ (this step ends a milestone)

## What I built

I added search by meaning to the step 07 multi-tenant server, in the same Neon tables and under the same row-level security.

- **A migration** (`db/migrations/0008_search_by_meaning.sql`): `CREATE EXTENSION vector`, `policy_documents` and `policy_passages` (company, document, line, text, `embedding vector(1024)`), and `description` and `description_embedding` columns on `products`. Forced row-level security with `USING` and `WITH CHECK` on the new tables, and HNSW indexes.
- **Policies for two companies** in `policies/`, three documents each (discounts, returns, credit terms), five numbered rules per document. Harbor Clinics lets a rep give 10% and a new customer's first order only 5%. Ridge Grocers allows 15% to everyone.
- **`npm run embed`** splits a policy file into one passage per rule, embeds each rule and each product description with `@cf/baai/bge-m3`, and loads them for one company.
- **Tools**: `search_sales_policy` (up to three passages with document, line and similarity, or `abstained: true` and a message), `find_products` (by meaning, plus by product code) and an admin-only `add_policy_document` that replaces a document in one transaction.
- **`evals/retrieval.json`**: twelve questions, six per company (five answerable, one off-topic). `npm run eval:retrieval` reports found-in-top-three and abstentions, and `npm test` fails if either drops below `evals/baseline.json`.
- **A deterministic test embedder**, and the real model behind the `AI` binding.

## Choices I made (and why)

- **One passage per rule, with the rule number as the "line".** An answer cites "Discount policy, rule 3", which a person can check. The document ID and line are the passage's key, together with the company.
- **Embed before the transaction.** The model call can be slow, and holding a database connection while it runs wastes the pool. `add_policy_document` also embeds before it opens the transaction, so a model failure leaves the old version untouched (a test checks this).
- **The threshold belongs to the model.** Each embedder carries its own thresholds. The test embedder uses 0.30. For bge-m3 I set 0.50 (policy) and 0.45 (product) as a starting point only. **I did not measure bge-m3**: I had no Cloudflare credentials here. The owner must run `npm run eval:retrieval:real` and tune `bgeM3Thresholds` in `src/embedder.ts`.
- **The test embedder is a test double.** It hashes words into 1,024 buckets with light stemming and a small synonym list. It proves my SQL, the threshold, the abstaining and the isolation. It says nothing about how good bge-m3 is.
- **Hybrid product search.** `npm run compare:product-search` asked three product-code questions three ways. Words found 2 of 3, meaning 1 of 3, hybrid 2 of 3 (with the test embedder). A code such as `ridge-cooler` does not appear in the description, so meaning missed it. I added words first, then meaning, because the question set showed it helps. The third question (`H-COOLER carrier`) is found by neither. I will repeat the run with bge-m3 before trusting that result.
- **Iterative index scans.** An approximate index finds its nearest neighbours across all companies, and the company filter is applied afterwards, so a company could get fewer than three rows. Each search sets `hnsw.iterative_scan = strict_order` for its transaction (pgvector 0.8 and later).
- **Backfill under forced RLS.** The migration writes product descriptions as the table owner. Forced row-level security applies to the owner unless that role has `BYPASSRLS`, so the migration turns `FORCE` off for that one update and back on, which works either way.
- **The connector gets only the vector functions.** Migration 0006 withdraws `EXECUTE` on new functions from `PUBLIC`, so the `<=>` operator failed for the connector (permission denied). `db/connector.sql` now grants exactly the vector extension's functions, and nothing else.

## How to run it

Node 24 (I used 24.22.1, installed on D: with NVM). From this folder:

```sh
npm ci
npm run typecheck
npm test                       # Worker tests (Miniflare), then Postgres + pgvector tests (PGlite)
npm run test:postgres          # only the PGlite tests
npm run eval:retrieval         # the retrieval question set, deterministic embedder, exits 1 below baseline
npm run compare:product-search # words vs meaning on product codes
npm run explain:search -- 1500 # EXPLAIN on the passages search, with 1,500 synthetic passages
```

The PGlite tests run real Postgres with pgvector (`@electric-sql/pglite-pgvector`) in WebAssembly, as the connector role with forced row-level security. They are never skipped and need no Docker or account. Files ending `.pg.test.ts` and everything in `test/postgres/` run there; the rest run in the Workers runtime. For a live local Worker set `STOCKROOM_DEV_EMBEDDER=test` to use the deterministic embedder instead of calling Workers AI.

## Deploy

Nothing is deployed and I created no cloud resource. The commands I will run:

```sh
# 1. Neon branches from step 07, then migrations on every tenant database (pgvector is created by the migration)
neonctl branches create --project-id <project-id> --name step-08 --parent step-07
neonctl branches create --project-id <project-id> --name step-08-dev --parent step-08
npm run db:migrate:all        # STOCKROOM_TENANT_DATABASES in .env, as in step 07

# 2. Connector login on the new branch, in an owner psql session
neonctl psql step-08 --project-id <project-id> --database-name neondb
#   ALTER ROLE stockroom_step08_connector LOGIN;
#   \password stockroom_step08_connector

# 3. Cloudflare resources for this step
npx cf auth login
npx cf d1 create learn-mcp-step-08-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create learn-mcp-step-08-settings
# Two Hyperdrive configs, caching off, created by me in my own terminal from hyperdrive.json (see step 07)
npx cf hyperdrive create --body "$(cat hyperdrive.json)"
```

The `AI` binding in `cloudflare.config.ts` needs no resource ID. **Workers AI is a remote service**: `cf dev` and a deploy both call it for real, and it is billed. Put the IDs from steps above into `cloudflare.config.ts` and deploy with `npx cf deploy --secrets-file .dev.vars.production`. `EMBEDDER=test` is only ever set by the test configuration and by `cf dev` when I ask for it; the deployed Worker has no such binding and uses Workers AI.

**Loading the policies.** I create a Workers AI API token in the dashboard (Workers AI permission only), put `WORKERS_AI_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN` in the ignored `.env` (not `CLOUDFLARE_API_TOKEN`, which `cf` would also read), then for each company, with that company's database owner URL as `STOCKROOM_OWNER_URL`:

```sh
npm run embed -- "<organization-id>" demo-harbor
npm run embed -- "<enterprise-organization-id>" demo-ridge     # against the dedicated database
```

**Tuning the threshold with the real model.** `npm run eval:retrieval:real` loads both policy sets into an in-memory database with bge-m3 embeddings (no Neon needed) and runs the twelve questions. `npm run eval:retrieval:real -- --threshold 0.55` tries another value. I will pick the value that keeps all ten answers and both abstentions, put it in `bgeM3Thresholds`, and raise `evals/baseline.json` only if retrieval got better.

**Prompts to try, as users of two companies:** "Can I give a new customer 15% off their first order?" (Harbor says 5% at most, Ridge allows it), "What's our returns rule for opened items?", "Who does the forklift licence?" (must abstain), "Do we sell anything for keeping vaccines cold?", "Find ridge-cooler", and as an admin "Add a document called gift-cards with these rules: 1. Gift cards cannot be exchanged for cash."

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Code in this folder, no secrets | `.dev.vars.example` and `.env.example` hold placeholders. The Workers AI token goes in an ignored `.env`. |
| Deployed, `/mcp` works | Pending. Commands in Deploy. |
| `evals/retrieval.json` runs in CI; found-in-top-three, abstentions and threshold recorded | `test/postgres/retrieval.test.ts` runs it in `npm test`. Numbers in Retrieval results below. |
| Passages and embeddings under forced RLS; one company's search never returns another's passage | `test/postgres/privileges.test.ts`, `matrix.test.ts` and `test/tenancy/search.pg.test.ts` |
| Claude and ChatGPT with screenshots | Pending until deployed. |
| Defence video | Pending. To be recorded after deploy. |
| Reflection | Below. |

## Retrieval results

With the deterministic test embedder at threshold 0.30 (the run CI makes): **10 of 10 answerable questions found in the top three, 2 of 2 off-topic questions abstained.** The weakest right answer scores 0.334 and the strongest wrong one 0.271, so the margin is thin. A stricter threshold (0.6) loses answers and a laxer one (0.1) loses abstentions, and `retrieval.test.ts` checks that the baseline catches both.

**Not measured with bge-m3.** I could not call Workers AI from here, so there are no real-model numbers yet, and I will not invent any. The 0.50 and 0.45 in `src/embedder.ts` are starting values.

## EXPLAIN, size and cost

`npm run explain:search -- 1500` (real Postgres and pgvector in WebAssembly):

- **15 passages (the demo data):** `Seq Scan on policy_passages`, cost 1.23. The planner ignores the HNSW index: reading 15 rows is cheaper. With sequential scans switched off it used the primary-key index on `org_id`, not HNSW.
- **1,515 passages:** `Index Scan using policy_passages_embedding_hnsw ... Order By: (embedding <=> ...)` with `Filter: (org_id = ...)`. At this size the index starts to win. The filter shows the post-filtering issue the iterative scan setting handles.
- **Size:** 1,515 passages took 8.4 MB of table and 12 MB of HNSW index, about 13.5 KB per passage, so roughly 13 MB per 1,000 and 1.3 GB per 100,000.
- **Workers AI cost:** I did not look up the current price. The bill is input tokens times the price per million tokens. A rule is about 30 tokens, so embedding 1,000 passages is about 30,000 tokens, and each question is a few tokens. Check the rate on Cloudflare's Workers AI pricing page. The deterministic embedder costs nothing.

## Tests

From a clean `npm ci` on Node 24.22.1, `npm run typecheck` has no errors and `npm test` passes **43 Worker tests and 117 Postgres tests (160 in all)**.

## Tenant isolation

- **Where the company comes from:** the signed token, chosen when the user connects. Role and tier are re-read from D1 on every request, and the tenant router picks the database, exactly as in step 07.
- **What enforces it:** `policy_documents` and `policy_passages` have forced row-level security (`USING` and `WITH CHECK` on `app.tenant_id`) and the company in every key. Every search query also filters on `org_id`. The search tools take only a question, and strict schemas reject a company or user ID.
- **Which tests prove it:** `test/tenancy/search.pg.test.ts` searches as each of three companies, including with another company's exact words, and checks every returned passage belongs to the caller; the same document ID written by two companies stays separate; the data matrix now probes the new tables and routes (reads, updates, deletes, inserts and no-company reads); and a fourth planted bug (a policy search with no `org_id`) passes the matrix but fails the query check, as the earlier ones do.
- **Not covered:** the real bge-m3 vectors. Isolation does not depend on them, since it is in the database.

## Reflection

- What I learned: A similarity search can only be as honest as its threshold. With a threshold of 0.1 the off-topic questions stopped abstaining, and the scores for the right answers and the wrong ones were close enough that I needed an eval, not a guess.
- What was hard, and how I got past it: Two database traps. The vector `<=>` operator failed with "permission denied" for the connector, because an earlier migration had withdrawn `EXECUTE` on new functions from everyone, so I granted the extension's functions to the connector and nothing else. And my first measure of the eval failed two questions, so I looked at the scores instead of lowering the bar, and found the threshold belongs to the model, so each embedder now carries its own.
- What I will learn next on my own: How bge-m3's scores actually spread on real policies once I can run it, and whether a reranker would fix the near-misses that the word-overlap test embedder cannot show me.
