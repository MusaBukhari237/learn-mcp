import { migrateEverywhere, openPostgres, tenantDatabasesSchema } from "./migrate-all.ts";

const raw = process.env.STOCKROOM_TENANT_DATABASES;
if (!raw) throw new Error("Set STOCKROOM_TENANT_DATABASES in an ignored .env file (see .env.example).");
const done = await migrateEverywhere(tenantDatabasesSchema.parse(JSON.parse(raw)), openPostgres);
console.log(`Stockroom migrations are current on: ${done.join(", ")}.`);
