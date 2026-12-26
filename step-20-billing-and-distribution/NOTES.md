# Step 20 · Subscription billing

Live server: https://learn-mcp-step-20.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

Free includes 100 calls, Team is USD 29 for 2,000 and Scale is USD 79 for 10,000 each UTC month. A company Durable Object reserves slots synchronously. Usage and upgrade queries remain available at the limit. A paid checkout is associated with the server-side session record. Only signed sandbox events change a plan. Cancellation blocks subsequent job authority checks. See DISTRIBUTION.md.

A verified Stripe event opens a read-only transaction scoped to one external ID. Forced row security restricts the lookup and rollback clears it. The corresponding tenant transaction then checks the saved session and plan. The routing trigger runs with caller privileges.

## Local verification

Typecheck, architecture, widget build and 12 targeted tests passed. The billing tests exercise Web Crypto signature verification, expiry, duplicate and late events, a forged metadata hint, company separation, cancellation and the synchronous quota core. No hosted concurrent load test is claimed. The sandbox events are in Live check.

Run from this step with Node 24.22.1 and npm ci, then npm run typecheck and npm test. The test script builds widgets first. The Postgres tests use PGlite with the restricted connector role. Run npm run check:secrets before committing. Run npm run architecture and follow evals/RUNBOOK.md. No paid model run or manual host pass has been recorded.

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 33 tools listed. 42 of 42 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 24 of 24 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order; draft saved; draft is still there on the next call; draft became an order; import queued; import asked first; queue finished: 2 saved, 1 refused; report started; Workflow waits for approval; Harbor cannot read the report; approved; report published; tool call became a task; task can be followed; Harbor cannot follow it; event types listed; the new orders were announced; destructive tool asks first, then works; the same yes cannot be used twice; audit log has the calls; plan unchanged until payment.
- **Sandbox billing:** 8 of 8 checks passed. An owner opened Stripe Checkout, a forged webhook was refused, Stripe's signed payment event moved that company from Free (100 calls) to Team (2,000), the other company stayed on Free, and a signed cancellation moved it back. The test card was submitted through Stripe's test API, not typed into the page.
- **What the first live run found:** checkout failed although every test passed. `fetch` with `redirect: "error"` is not available at this Worker's compatibility date, and the mock did not check it. It now uses `"manual"`, and [`test/checkout.test.ts`](test/checkout.test.ts) builds a real `Request` so the runtime checks the options.
- **Sandbox expiry:** the Stripe sandbox is unclaimed and ends on 2 January 2027 unless it is claimed. After that checkout says it is unavailable and plans stay as they are.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Deployment

See RELEASE.md for the isolated staging and production resources, release gates and rollback.
Check for an anonymous 401 and discovery metadata, then complete OAuth, use two companies, repeat the checks in Claude and ChatGPT and record evidence before tagging.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
