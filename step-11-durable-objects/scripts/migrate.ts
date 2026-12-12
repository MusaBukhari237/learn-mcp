import { postgres } from "../src/db.ts";
import { runMigrations } from "./migration-runner.ts";

const url = process.env.STOCKROOM_OWNER_URL;
if (!url) throw new Error("Set STOCKROOM_OWNER_URL in an ignored .env file.");
const client = postgres(url);
try {
  await client.connect();
  await runMigrations({ query: client.query.bind(client), exec: (text) => client.query(text) });
  console.log("Stockroom migrations are current.");
} finally {
  await client.end();
}
