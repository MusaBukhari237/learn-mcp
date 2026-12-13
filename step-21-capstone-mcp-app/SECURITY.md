# Stockroom Inventory security review

| Risk | Control | Evidence |
|---|---|---|
| Invalid auth or stale membership | Better Auth validates signatures and resources. The Worker rechecks issuer, audience, expiry, tenant grant and D1 membership. | test/http.test.ts and test/cimd-flow.test.ts |
| Metadata fetch or redirection outside policy | Only known HTTPS endpoints, bounded bodies, no automatic redirect. | test/client-metadata.test.ts |
| Guessing stock, order or supplier IDs | Restricted Neon role, transaction-local tenant, seven forced RLS policies, tenant-scoped foreign keys and explicit filters. | test/tenancy/inventory.pg.test.ts |
| Unauthorized approval | Admin scope plus current owner/admin role, checked again under the order lock. | Demotion, removal, wrong state and cross-company tests |
| Replayed or changed approval | Five-minute HMAC state binds caller, company, tool and argument hash. One use per nonce in the caller's Durable Object. | Approval substitution and replay tests |
| Double receipt | Row lock, status transition and unique receipt line in one transaction. | Repeated receipt test |
| Hostile supplier and order notes | Render as text. Mark fields untrusted. No external widget access. A note cannot initiate a tool. | Injection and supplier isolation tests |
| Log or secret exposure | Opaque identifiers, outcome and duration. The connector can append audit rows only. No user text in logs. | test/postgres/static-security.test.ts and npm run check:secrets |

## Residual risks

A manager can approve their own request. A client requiring two people needs a separate approver rule. Confirmations cannot prove that a human reviewed a text fallback. Supplier delivery and accounting reconciliation are manual. Production needs data retention terms and periodic access reviews.
