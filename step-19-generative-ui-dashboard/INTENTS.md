# Choosing a screen

| Ask | Tool and arguments | Screen |
|---|---|---|
| Review May 2026 | review_sales_month, month 2026-05 | KPIs and daily revenue with leading accounts |
| Who led June 2026? | review_sales_month, month 2026-06, focus accounts | Account table and KPIs |
| Compare the April 2026 trend to March | review_sales_month, month 2026-04, focus trend | Daily trend with prior-month comparison |
| Last five orders | list_orders, limit 5 | Orders |
| Orders containing TEA | list_orders, productId TEA | Filtered orders |
| Revenue by month | get_sales_summary, by month | Line chart |
| Top clients | get_sales_summary, by customer | Ranked bars |
| Product ranking | get_sales_summary, by product | Ranked bars |
| Enter a new sale | open_order_form | Editable form |
| Follow my report | get_report_status, runId from the earlier request | Report progress |

The monthly-sales-review skill guides a review. The first twenty sales cases and three dashboard cases in evals/cases.json are runnable with npm run evals. Record the actual screen in manual.md. The gallery is sample data.
