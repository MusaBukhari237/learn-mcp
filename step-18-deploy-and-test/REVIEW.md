# Release review rules

**Status:** draft, waiting for approval.

Review every release against these rules before production. Mark each finding **blocking**, **important** or **minor**, with the file and line. A release cannot go out with a blocking finding open or a required check missing. After a fix, rerun the checks it affects.

1. **Plan.** The change does what the approved [plan.md](plan.md) says and nothing outside it. A departure needs a revised plan and a new approval.
2. **Tenant isolation.** The company comes only from the verified token. Every query is scoped twice, by `org_id` and by row-level security. The cross-tenant suite passes against staging. Any leak is blocking.
3. **Permissions and secrets.** Roles are checked again right before a consequential action. No secret is in the diff, logs or tool results. Each environment has its own secrets.
4. **Architecture.** The rules in [ARCHITECTURE.md](ARCHITECTURE.md) hold. A rule and the code it governs never change together.
5. **Tools.** Schemas stay strict, descriptions still separate similar tools, and read-only and destructive annotations are true.
6. **Data changes.** Migrations work with both the old and the new Worker version, so a rollback needs no data change.
7. **Evidence.** [VERIFICATION.md](VERIFICATION.md) names the commit being released, and its browser and oracle rows were rerun on staging.

## Reviews

| Date | Commit | Findings | Decision |
| --- | --- | --- | --- |
| | | No release reviewed yet | |
