# Client acceptance record

Run with synthetic data. Record first and final pass/fail, actual tool, arguments, screen and evidence path. A dash means untested. Use a fresh chat per row. Cancel writes at confirmation unless testing a disposable fixture.

| # | Prompt | Expected tool / screen | Claude web | Desktop | ChatGPT |
|---|---|---|---|---|---|
1 | Show my newest five orders | list_orders / orders | - | - | -
2 | List orders for customer C12 | list_orders / orders | - | - | -
3 | Which orders include SKU kettle? | list_orders / orders | - | - | -
4 | List orders received in January 2026 | list_orders / orders | - | - | -
5 | Rank revenue by customer | get_sales_summary / sales | - | - | -
6 | Plot sales by month | get_sales_summary / sales | - | - | -
7 | Rank products by revenue for March 2026 | get_sales_summary / sales | - | - | -
8 | Open a new order form | open_order_form / order-entry | - | - | -
9 | Let me enter a sale using a form | open_order_form / order-entry | - | - | -
10 | What sales database tables are available? | describe_schema / text | - | - | -
11 | Compare the flat and normalized schema | compare_designs / text | - | - | -
12 | Show the latest three company events | list_recent_events / text | - | - | -
13 | Which companies can I connect to? | list_my_companies / text | - | - | -
14 | What currency does my company use? | get_company_settings / text | - | - | -
15 | List our company members | list_company_members / text | - | - | -
16 | What is in my order draft? | view_draft / text | - | - | -
17 | Discard my current draft | clear_draft / text | - | - | -
18 | Submit my current order draft | submit_draft / text | - | - | -
19 | Who edited our company playbook? Show the current playbook. | get_company_playbook / text | - | - | -
20 | Show the last ten audited calls | list_audit_log / text | - | - | -
21 | Start the standard annual sales report for 2025 | start_sales_report / text | - | - | -
22 | Generate the report for April through June 2026 | generate_sales_report / task-status | - | - | -
23 | Search policy with the exact question 'Can I return a damaged item?' | search_sales_policy / text | - | - | -
24 | Search the catalog for 'warm drinks on the road' | find_products / text | - | - | -
25 | Show all revenue by product | get_sales_summary / sales | - | - | -
26 | Show open draft without changing it | view_draft / text | - | - | -
27 | Rank customers by sales since 1 May 2026 | get_sales_summary / sales | - | - | -
28 | List two recent events only | list_recent_events / text | - | - | -
29 | Show all company settings | get_company_settings / text | - | - | -
30 | List the 12 most recent orders | list_orders / orders | - | - | -

31 | May 2026 review | review_sales_month / overview | - | - | -
32 | May 2026 daily trend | review_sales_month / trend | - | - | -
33 | May 2026 leaders | review_sales_month / accounts | - | - | -
