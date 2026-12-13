# Following a request

In Workers Observability filter logs by event stockroom.tool, then requestId. The fields include the tenant-scoped actor, tool, outcome, durationMs and a short error class. Never record payloads, customer names or credentials. Use the associated trace to separate database time, queue submission and Workflow creation. Check failures over total calls and p95 duration by tool against the previous deployment. Investigate a sharp rise in refusals separately from server failures. Check the dead-letter queue before retrying an import. Audit failure is its own log event.

Workers tests cover HTTP authentication, scopes, queue handlers and Durable Objects. The Postgres suite runs tools, tasks, events, skills, resources and policy checks with two shared companies and an isolated enterprise company. Widget tests cover interactions and accessibility. Model routing and actual host rendering need separate checks in evals/.
