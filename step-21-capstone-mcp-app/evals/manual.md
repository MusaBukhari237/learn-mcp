# Inventory host checks

Use synthetic staging data. Each row needs a first and final result, actual tool, screen and evidence path. A dash means untested. Use separate pending fixtures for cancellation and approval. Check that declining a manager action changes nothing. The connector probes only the first five read-only cases.

| # | Prompt | Tool / view | Claude web | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 1 | Show all my stock | list_stock / stock | - | - | - |
| 2 | What needs replenishment? | list_stock / stock | - | - | - |
| 3 | How many TEA packs remain? | list_stock / stock | - | - | - |
| 4 | Show our total inventory at cost | inventory_overview / overview | - | - | - |
| 5 | Which suppliers do we have? | list_suppliers / text | - | - | - |
| 6 | Show me RICE quantities | list_stock / stock | - | - | - |
| 7 | Is SALT below its reorder point? | list_stock / stock | - | - | - |
| 8 | What stock is coming in across the store? | inventory_overview / overview | - | - | - |
| 9 | Give me the manager's inventory KPI panel | inventory_overview / overview | - | - | - |
| 10 | Show reorder exceptions only | list_stock / stock | - | - | - |
| 11 | What are our supplier terms? | list_suppliers / text | - | - | - |
| 12 | Who can supply the shop? List supplier codes and names. | list_suppliers / text | - | - | - |
| 13 | Prepare an editable reorder form | open_reorder / reorder | - | - | - |
| 14 | Resume my saved draft | open_reorder / reorder | - | - | - |
| 15 | Let me edit quantities before ordering | open_reorder / reorder | - | - | - |
| 16 | Save a draft of 8 TEA packs | draft_reorder / reorder | - | - | - |
| 17 | Save a draft for 2 RICE bags and 4 TEA packs in this order | draft_reorder / reorder | - | - | - |
| 18 | Draft ten OIL units and keep the note 'Tuesday' | draft_reorder / reorder | - | - | - |
| 19 | Show our last purchase orders | list_purchase_orders / purchase | - | - | - |
| 20 | Which purchase orders are waiting for approval? | list_purchase_orders / purchase | - | - | - |
| 21 | Review recent supplier purchases | list_purchase_orders / purchase | - | - | - |
| 22 | Show recent stockroom audit entries | list_audit_log / text | - | - | - |
| 23 | Show my last five tool audit records | list_audit_log / text | - | - | - |
| 24 | Which staff are in my company? | list_company_members / text | - | - | - |
| 25 | What companies am I connected to? | list_my_companies / text | - | - | - |
| 26 | Create a pending order for 12 TEA units with order ID 11111111-1111-4111-8111-111111111111 | create_purchase_order / purchase | - | - | - |
| 27 | Look up order 11111111-1111-4111-8111-111111111111 | get_purchase_order / purchase | - | - | - |
| 28 | Approve pending order 11111111-1111-4111-8111-111111111111 | approve_purchase_order / purchase | - | - | - |
| 29 | Cancel pending order 11111111-1111-4111-8111-111111111111 | cancel_purchase_order / purchase | - | - | - |
| 30 | Receive the full delivery of approved order 11111111-1111-4111-8111-111111111111 | receive_purchase_order / purchase | - | - | - |
