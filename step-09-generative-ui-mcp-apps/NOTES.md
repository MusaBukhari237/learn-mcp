# Step 09: Generative UI with MCP Apps — notes

Live server: https://learn-mcp-step-09.stockroom-mb237-b.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

## What I built

I gave the step 08 server a face. Three tools now return a screen as well as data, and a fourth tool (`create_order`) is called from inside one of the screens.

- **Orders table** (`list_orders` → `ui://stockroom/orders.html`). Sortable, paged, with the header "12 loaded of 37 matching orders". The new `totalMatching` comes from a count query that shares its filter with the page query. A "Load more" button asks the host to call `list_orders` again with the same filters and the next cursor.
- **Sales chart** (`get_sales_summary` → `ui://stockroom/sales.html`). A line or bar trend when the result is a full run of months (a month with no sales is drawn as zero), and a ranked bar list for customers, products, or months when the twenty-row cap cut the result off. A hidden data table repeats every point for screen readers.
- **Order form** (new `open_order_form` → `ui://stockroom/order-entry.html`). It offers this company's customers and products, today's date from the server, and calls `create_order` through the host when the user submits.
- **Text fallback.** Every result has a one-line summary and a readable text block with the same facts (IDs, amounts, the next cursor, the customer and product lists). A client that cannot show MCP Apps still gets a usable answer.
- **The widgets** are in `widgets/` (React 19, `@modelcontextprotocol/ext-apps`). `npm run build:widgets` writes one self-contained HTML file per widget; the Worker imports them as text (`?raw`) and serves them as `ui://` resources with the MIME type `text/html;profile=mcp-app`.
- **Shared contracts.** `src/contracts.ts` holds the Zod schemas for every tool's input and output. The Worker uses them for `inputSchema`/`outputSchema`, and the widgets import the very same objects to check what arrives and what comes back. A test asserts they are the same object.

I also brought the dashboard parts (KPI tile, breakdown bar, top accounts, notice, and a dashboard that validates each panel on its own) into `widgets/src/` for step 19. No step 09 tool serves them and they are not built into a served page; the gallery shows them. I did not bring the inventory screens, which belong to step 21.

## Choices I made (and why)

I limited browser auth to the sign-in and connector routes, kept DCR without outbound callbacks, and capped approved HTTPS metadata at 64 KiB and five seconds.
I accept invitations in one D1 transaction after the operator verifies the mailbox, and merge partial settings updates in Postgres.

- **Success only on a receipt.** The form says "Order … recorded" only when `create_order` returns a result that `createOrderResult` accepts (a UUID order ID, a line count, a total). `{status:"pending"}`, `{success:true}`, an error, or a thrown call all show a problem, keep the typed values, and warn that a retry can create a second order (the tool is not idempotent). The total shown after success is the server's, not the form's estimate.
- **The form's request is checked with the server's schema** (`createOrderInput`) before anything is sent. It cannot send a company, a user or a tool name: the tool name is fixed in code and the schema is strict.
- **No company anywhere in the widget.** The widget has no token and no company ID. Its calls go through the host as the signed-in user, so the tenant context decides everything, like any other call.
- **Matching versus loaded.** A table that shows a page of a longer list has to say so. `list_orders` returns `totalMatching` (and echoes its filters), and the header, the pager ("Showing 1–5 of 12 loaded") and the button ("Load 25 more") all agree with the rows.
- **A trend only when it is honest.** `get_sales_summary` returns at most twenty groups, largest first. If that cut months off, a line through them would hide the gaps, so the widget switches to ranked bars and says "The 11 largest months · narrow the date range". The result carries `capped` for this.
- **Money in the currency's minor unit.** The company's currency comes from its settings (step 7), and the formatter reads the currency's digits (USD 2, JPY 0, KWD 3), so 825 is $8.25, ¥825 or KWD 0.825. Formatters are built once and cached; the host's locale applies. Calendar days and months are formatted in UTC, so nobody west of Greenwich sees the day before.
- **One test host, no browser.** The widget tests run in jsdom in plain Node, and the host tests use the real `AppBridge` from ext-apps on an in-memory transport, so a grader needs no browser download. I looked at the visuals with a real browser once (screenshots in `widgets/shots/`).
- **Full Zod, not `zod/mini`, in the widget.** It adds about 7 KB gzip per widget, and in return the server and the widget use literally the same schema objects.
- **Dates for the form come from the server** (`today`), not the browser's clock.
- **Widget pages hold no data.** They are the same bytes for every company, which a test proves by reading them as three companies and searching them for every company's names and IDs.

### CSP, sandbox and payload size

- The host runs the page in a sandboxed iframe. Each page carries its own `Content-Security-Policy` meta (`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'`) and the resource declares an empty `csp` (`connectDomains: []`, `resourceDomains: []`). Nothing loads from a CDN, and the widget makes no request except through the host. A test checks that no page has a `<script src>`, `<link>`, `@import`, remote `url()` or `connect-src`.
- No `window.openai` or any client-specific API. Only `@modelcontextprotocol/ext-apps`.
- **Payload.** The tool results stay small on purpose: pages of at most 30 orders, at most 20 summary rows, at most 100 customers and 100 products on the form (with `moreCustomers`/`moreProducts` flags). The big part is the page itself, served once through `resources/read`: React and the MCP Apps client are inside each file (see Design).

## Design

- **Tokens.** Light and dark are two sets of tokens in `widgets/src/theme.css`, plus twelve series colours (so a breakdown with twelve segments never repeats a colour). Every role is a local alias of a host variable (`--color-background-primary`, `--color-text-primary`, `--font-sans`, `--border-radius-lg`, …), with a fallback, so a host that sends its own palette wins and one that sends nothing still looks right. The host's theme sets `data-theme` and a host variable it stops sending is removed again.
- **Contrast is measured, not eyeballed.** `theme.test.ts` reads the tokens and checks 4.5:1 for every text-on-surface pair and 3:1 for chart lines, input borders, the focus ring and each of the twelve series colours, in both themes. It made me darken the input border and the comparison line.
- **Accessibility.** Text labels and direction arrows beside every colour; real `<table>`, `<th scope>`, `aria-sort`, labelled controls; a hidden data table behind the chart; keyboard walk of chart points (arrows, Home, End, Escape) with a spoken value on each; a 3 px focus ring; focus moves to the confirmation after a successful order and back to the first field on "Start another order"; reduced motion and forced colours are handled. axe-core finds no violations in any view (structure and names; contrast is covered by the token test).
- **Layout.** Container queries follow the chat column, not the window. At 360 px the table moves order ID and date under the customer and keeps sorting in a select.
- **Bundle sizes** (whole HTML, gzip level 9, from `widgets/dist/sizes.json`; each includes React, ext-apps, Zod and its own styles): orders 471,711 B / 134,365 B, sales 476,394 B / 135,983 B, order form 472,560 B / 134,640 B. The test budget is 150 KB gzip each. They are well above a lean widget; most of it is React DOM. I did not try Preact.

## How to run it

Node 24 (I used 24.22.1, installed on D: with NVM). From this folder:

```sh
npm ci
npm run typecheck        # cf workers types, the Worker, then the widgets
npm run build:widgets    # writes widgets/dist/*.html (also run by dev, deploy and test)
npm test                 # builds the widgets; Worker tests; Postgres tests (PGlite); widget tests (jsdom)
npm run test:widgets     # only the widget tests
npm run dev              # cf dev (needs the connector URLs in .env, see NOTES of step 07)
```

To look at every screen, light and dark, 680 px and 360 px, open `widgets/dist/gallery.html` after a build. In the gallery, ordering 7 units gets no receipt and 13 or more is declined, so every error path can be seen. The MCP Inspector (`npx @modelcontextprotocol/inspector`) shows the tools, the `_meta.ui` link and the `ui://` resources against `cf dev`.

## Deploy

Nothing is deployed and I created no cloud resource. This step needs its own copies of the step 08 resources (names use `step-09`):

```sh
neonctl branches create --project-id <project-id> --name step-09 --parent step-08
neonctl branches create --project-id <project-id> --name step-09-dev --parent step-09
npm run db:migrate:all        # no new migration in this step; it creates the step 09 connector role
neonctl psql step-09 --project-id <project-id> --database-name neondb
#   ALTER ROLE stockroom_step09_connector LOGIN;  \password stockroom_step09_connector

npx cf auth login
npx cf d1 create learn-mcp-step-09-auth
npx cf d1 migrations apply "<D1_DATABASE_ID>" --dir ./migrations
npx cf kv namespaces create learn-mcp-step-09-settings
# Two Hyperdrive configs, caching off, created by me from hyperdrive.json (see step 07)
npx cf hyperdrive create --body "$(cat hyperdrive.json)"
```

Put the IDs in `cloudflare.config.ts` (the `00000000…009` and `…119` values are placeholders), then `npm run deploy` (it builds the widgets first). Load the policies for step 08's search with `npm run embed` as before.

**Prompts to try, as users of two companies:** "Show me my orders" (the table), "Show me orders for harbor-customer from January" (filters), "How are sales going by month?" (the trend), "Which customers bring in the most?" (the ranking), "I want to enter an order" (the form), "Record an order for harbor-customer: 2 harbor-tape" (no form, `create_order` directly).

For the invitation demo, I use a test account whose mailbox a Stockroom operator has independently verified. The operator records that check in this step's D1 database before the invitee opens the link. I follow the operator-assisted verification procedure in [Step 07 notes](../step-07-multi-tenancy/NOTES.md#deploy).

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Code in this folder, no secrets | `.dev.vars.example` and `.env.example` hold placeholders. |
| Deployed, `/mcp` works | Yes. See Live check. |
| Tenant isolation: widgets show only the signed-in company's data, every tool a widget calls re-checks the caller's company | `test/tenancy/widgets.pg.test.ts` (screens, counts, forged form requests, pages hold no data), `cross-tenant.pg.test.ts`, the data matrix (now probes the form's query), `index.test.ts` (through the real auth path). |
| Works in Claude | Pending: `claude.png`. |
| Works in ChatGPT | Pending: `chatgpt.png`. |
| Screenshots in the folder | Pending. `widgets/shots/` holds the gallery in a browser, which is not the same thing. |
| NOTES.md starts with the live URL | Yes. |
| Reflection | Pending, in my own words. |

## Tests

On Node 24.22.1, I ran typecheck and the full test suite. All 61 Worker, 158 Postgres and 92 widget tests (311 total) passed. I ran the Postgres and widget suites serially on this machine. Worker tests cover the protected Stockroom invitation path and the closed raw Better Auth route.

The widget tests cover: formatting (USD, JPY, KWD, locale, UTC days, one formatter built once); the shared contracts and per-panel dashboard validation; the orders table (counts agree with rows, sorting, load more, failures, hostile names); the chart (totals, zero-filled months, data table, keyboard, ranking, capped months); the form (receipt only, no receipt, declined, thrown, double submit, validation, focus after success and restart); a real MCP Apps host (theme, locale, style variables, tool results, tool calls); axe; colour contrast of both themes; and the built bundles (self-contained, CSP, size, start without an error).

## Live check · 26 December 2026

Run against the deployed Worker over Streamable HTTP, after signing in through its own sign-in, company and consent pages.

- **Strangers:** no token and a forged token both get 401, and the discovery documents agree with each other.
- **Reads:** 16 tools listed. 32 of 32 calls passed across two sample companies. Each company's own names appeared in its answers and never in the other's.
- **Writes and background work:** 4 of 4 checks passed in a separate test company: order recorded; a customer that is not theirs is refused; a company in the input is refused; Harbor does not see the order.
- **Free plan:** requests are answered inside a Durable Object ([`src/request-runner.ts`](src/request-runner.ts)), because sign-in went over the free plan's 10 ms of CPU per Worker request.
- **Not covered:** choosing the tool. That needs Claude and ChatGPT.

## Tenant isolation

- **Where the company comes from:** the signed token, as in step 07. Role and tier are re-read on every request. No new tool takes a company or user ID, and the strict schemas reject one (tested for `open_order_form` too).
- **What enforces it:** the same forced row-level security and `org_id` in every query. The count query and the form's customer and product queries filter on `org_id` like the rest, and the query-scan test fails any that does not. The widgets have no data and no credentials.
- **Which tests prove it:** `widgets.pg.test.ts` acts as each of three companies against each of the others: no other company's value on the table, the chart or the form, the count ignores the other company's IDs, a forged form request (the other company's customer or product) is refused and creates nothing, and every `ui://` page is identical for everyone and contains no company's names.

## Client support

MCP Apps (`io.modelcontextprotocol/ui`, standard APIs only) is the target in Claude and in ChatGPT as a custom MCP server. I could not test in either from here. A client that does not render MCP Apps ignores `_meta.ui` and shows the text result.

## Build findings

- **Finding:** a screen has to tell the truth about the data behind it. Showing "12 orders" for a page of 37, or "Order placed" before the server answers, is the kind of bug that only a test of the exact header and the exact receipt finds.
- **Problem and fix:** the first run of my count query was flagged by the "every query has an `org_id`" scan, because the filter lived in a shared fragment; I wrote the company condition into each query so it is visible. Another fix: the routing test expected one connection per call, and the currency lookup now opens a second, so I changed it to check that every connection goes to the right database.
- **Open question:** how Claude and ChatGPT actually size and cache the frame, and whether the 130 KB pages are worth shrinking.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
