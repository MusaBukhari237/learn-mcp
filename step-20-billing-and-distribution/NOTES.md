# Step 20 · Subscription billing

Live server: pending deployment  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

Free includes 100 calls, Team is USD 29 for 2,000 and Scale is USD 79 for 10,000 each UTC month. A company Durable Object reserves slots synchronously. Usage and upgrade queries remain available at the limit. A paid checkout is associated with the server-side session record. Only signed sandbox events change a plan. Cancellation blocks subsequent job authority checks. See DISTRIBUTION.md.

A verified Stripe event opens a read-only transaction scoped to one external ID. Forced row security restricts the lookup and rollback clears it. The corresponding tenant transaction then checks the saved session and plan. The routing trigger runs with caller privileges.

## Local verification

Typecheck, architecture, widget build and 12 targeted tests passed. The billing tests exercise Web Crypto signature verification, expiry, duplicate and late events, a forged metadata hint, company separation, cancellation and the synchronous quota core. No real Stripe event or hosted concurrent load test is claimed.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. Run npm run architecture and follow evals/RUNBOOK.md. No paid model run or manual host pass has been recorded.

## Deployment

See RELEASE.md for the isolated staging and production resources, release gates and rollback.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
