import { z } from "zod";

// This Worker sends no email, so a new invitee's mailbox is confirmed by the operator, out of band (for example by
// replying to a message from that address). This prints the one statement that marks it verified. It does not run
// anything: you read it, and you run it against the auth database yourself.

const address = z.email().max(254).refine((value) => !/['";\\]/.test(value), "That address has a character this helper will not put in SQL.");
const parsed = address.safeParse(process.argv[2]);
if (!parsed.success) {
  console.error("Usage: npm run auth:verify-email -- someone@example.com");
  console.error(parsed.error.issues[0]?.message);
  process.exit(1);
}
const email = parsed.data.toLowerCase();

console.log(`-- Marks ${email} as verified, only if the account exists. Run it in the D1 console of learn-mcp-step-16-auth,
-- or with: npx cf d1 execute <D1_DATABASE_ID> --command "<the statement below>"
UPDATE "user" SET "emailVerified" = 1 WHERE lower("email") = '${email}';
-- Check it:
SELECT "id", "email", "emailVerified" FROM "user" WHERE lower("email") = '${email}';`);
