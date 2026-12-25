# Business oracle

The right answers, worked out **without** the server: a person fills in **Answer** and **How** from [`seed-rows.csv`](seed-rows.csv) in a spreadsheet or by hand. `npm run verify:oracle` refuses to run while any case is blank, then compares each answer with the live server.

**Status:** cases proposed from the acceptance tests in [CLIENT.md](../CLIENT.md). The client has not confirmed them and the answers are not worked out yet.

**Test users.** A manages the first sample store and B the second. Both start from the same opening counts with different supplier names.

**Proposed match rule.** Exact text. Money is in hundredths of a rupee (PKR 1 = 100) and must agree exactly.

**When to run.** On freshly seeded staging data, before anyone drafts or receives an order.

| ID | As | Question | Call | Read | Answer | How |
| --- | --- | --- | --- | --- | --- | --- |
| O1 | A | How many products are below their reorder point? | `list_stock {"lowOnly":true}` | `products.length` | | |
| O2 | A | How many units are on the shelf in all? | `inventory_overview {}` | `summary.units` | | |
| O3 | A | What is that stock worth at cost? | `inventory_overview {}` | `summary.value` | | |
| O4 | A | What is the tea on the shelf worth at cost? | `list_stock {"sku":"TEA"}` | `summary.value` | | |
| O5 | A | Salt sits exactly on its reorder point. Is it on the reorder list? (count) | `list_stock {"sku":"SALT","lowOnly":true}` | `products.length` | | |
| O6 | A | Do we stock a product with the code COFFEE? (count) | `list_stock {"sku":"COFFEE"}` | `products.length` | | |
| O7 | A | How many units are already on the way? | `inventory_overview {}` | `summary.incoming` | | |
| O8 | A | Which supplier is listed first by code? | `list_suppliers {}` | `suppliers.0.name` | | |
| O9 | B | Which supplier is listed first by code? | `list_suppliers {}` | `suppliers.0.name` | | |
| O10 | B | Open a purchase order that is not B's. Is it refused? (true or false) | `get_purchase_order {"poId":"00000000-0000-4000-8000-000000000000"}` | `isError` | | |

O10 uses a made-up ID on fresh data. After the acceptance run, repeat it with the ID of A's real order.

The acceptance tests that change data (saving a draft, approving, receiving the same order twice) are checked in the browser, because each depends on the step before it. Work out the units on the shelf after one delivery of 32 tea and 18 rice here, before that run: **____**

After a first run where everything matches, add one case with a deliberately wrong answer, check that it is reported as a mismatch, record that in `VERIFICATION.md` and remove it.
