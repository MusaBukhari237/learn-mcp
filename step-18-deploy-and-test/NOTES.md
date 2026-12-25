# Step 18 · Environment isolation

Live server: pending deployment  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___  
Defence video: pending

The mode changes the Worker, queue, Workflow and authentication names together. D1, KV, domain and Hyperdrive IDs come from the corresponding environment. The suffix also travels into queue routing so a staging delivery cannot be accepted by production. Separate Workers own separate Durable Object namespaces. No live rollout or rollback rehearsal has taken place.

## Local verification

Typecheck and eight queue tests passed. The CLI type generator can omit mode, so the default is development. The staging smoke test requires a real challenge and two different company markers.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. Run npm run architecture and follow evals/RUNBOOK.md. No paid model run or manual host pass has been recorded.

## Deployment

See plan.md for the environments, RELEASE.md for the release gates and rollback, REVIEW.md for the review rules and VERIFICATION.md for the evidence.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
