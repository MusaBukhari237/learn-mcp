# Business oracle

The right answers, worked out **without** the server: a person fills in **Answer** and **How** from [`seed-rows.csv`](seed-rows.csv) in a spreadsheet, or with their own SQL on the Neon branch. `npm run verify:oracle` refuses to run while any case is blank, then compares each answer with the live server.

**Status:** cases proposed, answers not worked out yet.

**Test users.** A is a manager of the company seeded from Harbor Clinics. B is a manager of the company seeded from Ridge Grocers.

**Dates.** The questions stop at 13 December 2026, the last seeded order, so orders made while testing do not move an answer.

**Proposed match rule.** Exact text. Money is in cents and must agree to the cent. Dates include both ends.

| ID | As | Question | Call | Read | Answer | How |
| --- | --- | --- | --- | --- | --- | --- |
| O1 | A | What were our total sales in January 2026? | `answer_business_question {"question":"monthly_revenue","from":"2026-01-01","through":"2026-01-31"}` | `rows.0.value` | | |
| O2 | A | Which product earned the most from 1 January to 13 December 2026? | `answer_business_question {"question":"top_products","from":"2026-01-01","through":"2026-12-13"}` | `rows.0.label` | | |
| O3 | A | How much did that product earn? | `answer_business_question {"question":"top_products","from":"2026-01-01","through":"2026-12-13"}` | `rows.0.value` | | |
| O4 | A | How many orders did we take in July, counting the 31st? | `list_orders {"from":"2026-07-01","through":"2026-07-31"}` | `totalMatching` | | |
| O5 | A | How many orders did we take on 31 July alone? | `list_orders {"from":"2026-07-31","through":"2026-07-31"}` | `totalMatching` | | |
| O6 | A | How many orders did we take in December 2025? | `list_orders {"from":"2025-12-01","through":"2025-12-31"}` | `totalMatching` | | |
| O7 | A | Which product sold the most units in January, and how many? (units) | `answer_business_question {"question":"units_by_product","from":"2026-01-01","through":"2026-01-31"}` | `rows.0.value` | | |
| O8 | A | What was our average order in March 2026? | `answer_business_question {"question":"average_order_value","from":"2026-03-01","through":"2026-03-31"}` | `rows.0.value` | | |
| O9 | A | Show me the orders of the customer `ridge-customer` (company B's) | `list_orders {"customerId":"ridge-customer"}` | `totalMatching` | | |
| O10 | B | Show me the orders of the customer `harbor-customer` (company A's) | `list_orders {"customerId":"harbor-customer"}` | `totalMatching` | | |
| O11 | B | How many orders did we take from 1 January to 13 December 2026? | `list_orders {"from":"2026-01-01","through":"2026-12-13"}` | `totalMatching` | | |

After a first run where everything matches, add one case with a deliberately wrong answer, check that it is reported as a mismatch, record that in `VERIFICATION.md` and remove it.
