# Controlled release

- [ ] Review the version and changelog, backwards-compatible migrations, test fixtures and the last known good Cloudflare version. Record both version IDs and the Git SHA.
- [ ] Give each environment its own D1, KV, database branches, Hyperdrive configs, Worker secrets and workers.dev hostname. Set STOCKROOM_STAGING_D1_ID, STOCKROOM_STAGING_KV_ID, STOCKROOM_STAGING_SHARED_ID and STOCKROOM_STAGING_SUBDOMAIN. Use the PRODUCTION prefix for production. DOMAIN optionally enables a custom hostname. No real customer data in staging.
- [ ] Apply D1 migrations locally first, then to the matching database. Run db:migrate as the owner. Set BETTER_AUTH_SECRET and CONFIRMATION_SECRET separately in each Worker. Configure the release environment with required reviewers and the matching account token. Leave ENABLE_RELEASES_21 disabled until these exist.
- [ ] Deploy the staging build, check the OAuth challenge, exercise the tenant matrix, capture both client results and run evals. Reject a regression. Rebuild production bindings from the same tested SHA. Sign off only after checking the diff.
- [ ] Rerun `npm run verify:oracle` and the browser check on staging, and update VERIFICATION.md for the commit being released. A mismatch stops the release.
- [ ] Start with internal traffic. Watch refusals, p95 latency, failed job counts and the dead-letter queue. Stop on an isolation failure. Avoid a split rollout across incompatible schema versions.
- [ ] For rollback, pause new writes, restore the last compatible Worker version in Cloudflare Deployments, then repeat the two-company smoke checks. Reconcile in-flight jobs by ID. Never reverse a data migration blindly. Record times, impact and the actual result. A live rollback rehearsal is pending.
