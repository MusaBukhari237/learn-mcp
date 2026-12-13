import { postgres } from "../src/db.ts";
import { seedDemo } from "./demo-seed.ts";

const [target, source = "demo-harbor"] = process.argv.slice(2);
const url = process.env.STOCKROOM_OWNER_URL;
if (!target || !url || !["demo-harbor", "demo-ridge"].includes(source)) {
  throw new Error("Set STOCKROOM_OWNER_URL in .env and run npm run db:seed -- <organization-id> [demo-harbor|demo-ridge].");
}
const client = postgres(url);
try {
  await client.connect();
  await client.query("BEGIN");
  try {
    await seedDemo(client, source, target);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
} finally {
  await client.end();
}
