# Stockroom Sales · directory submission draft

**Listing copy** — Ask about orders and revenue, review a month or prepare a draft sale without leaving your conversation. Owners can manage their team. A manager approves reports before publication.

## Before applying

- [x] Standard MCP Apps resources with a text fallback, named scopes and no external widget dependencies.
- [x] Company-scoped counters. Listed mode removes plan and upgrade tools and the upgrade offer. Set STOCKROOM_PRODUCTION_LISTED=true for a ChatGPT directory build.
- [x] Test credentials only. Set STRIPE_KEY and STRIPE_WEBHOOK_SECRET separately through Worker secret prompts. Register /billing/webhook for checkout.session.completed and customer.subscription.deleted in the sandbox. The API creates the subscription price during checkout. A redirect alone grants no plan rights.
- [ ] Verify the reviewer account in a new synthetic company. Provide a member login and an admin login through the directory's secure fields. Expire them after review.
- [ ] Capture the OAuth screen, orders table, chart, order confirmation, report and denied access in both hosts. Show checkout only in the private test-mode walkthrough.
- [ ] Publish approved terms, privacy and support URLs. Verify the domain and complete both directories' current review forms. No submission was made.

## Privacy draft

Stockroom stores account identifiers and company membership, business records, drafts, subscription references and limited operational logs. Cloudflare hosts authentication and execution. Neon holds company business data. Stripe processes test checkout. Never send card data in chat. Company administrators manage membership. A customer must agree retention, export, deletion and support procedures before sharing real records.

## Terms draft

Authorized staff may use their company's records only. Confirm purchases and important decisions against the original records. This preview is for synthetic data and test payments. No service level or real payment processing is offered. A live subscription requires separate approval of the price, cancellation and refund terms.

Review against [OpenAI guidelines](https://developers.openai.com/apps-sdk/app-submission-guidelines/) and [Claude connectors](https://claude.com/connectors) before application.
