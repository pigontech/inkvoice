/**
 * Turns two-factor sign-in off for one user, for the only owner of an install
 * who lost both the phone and the recovery codes:
 *
 *   bun run packages/backend/src/scripts/disable-two-factor.ts <username>
 *
 * Whoever can run this already has the database. Another owner does it under
 * Users instead. It works while the app runs, and reads DATABASE_PATH on its
 * own, like backup.ts, because it needs none of the app's secrets.
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { dbStorage } from "../database/connection";
import { logActivity } from "../services/activity.service";
import { disableTwoFactor } from "../services/two-factor.service";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [username] = process.argv.slice(2);
if (!username) {
  fail("Usage: bun run packages/backend/src/scripts/disable-two-factor.ts <username>");
}

const path = resolve(process.env.DATABASE_PATH || "./data/invoice.db");
if (!existsSync(path)) {
  fail(`There is no database at ${path}. Set DATABASE_PATH to the one the app uses.`);
}

const db = new Database(path, { readwrite: true, create: false });
db.exec("PRAGMA busy_timeout = 5000");

dbStorage.run({ db }, () => {
  const users = db.query("SELECT id, username FROM users ORDER BY username").all() as {
    id: string;
    username: string;
  }[];
  const user = users.find((u) => u.username === username);
  if (!user) {
    fail(`There is no user "${username}". Users: ${users.map((u) => u.username).join(", ")}`);
  }
  if (!disableTwoFactor(user.id)) {
    console.log(`Two-factor sign-in was not on for ${username}. Nothing changed.`);
    return;
  }
  logActivity({
    action: "two_factor_disabled",
    resource_type: "user",
    resource_id: user.id,
    metadata: { target_username: username, via: "command" },
  });
  console.log(`Two-factor sign-in is off for ${username}. The password is enough to sign in now.`);
});
db.close();
