import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { buildAuth } from "./src/auth";

// The CLI needs a SQLite dialect to emit SQL. Runtime authentication uses D1.
export const auth = buildAuth(
  new DatabaseSync(":memory:"),
  "http://localhost:8787",
  randomBytes(32).toString("base64"),
  async () => { throw new Error("This configuration only generates the auth schema."); },
  async () => { throw new Error("This configuration only generates the auth schema."); },
);
