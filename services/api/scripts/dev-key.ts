/**
 * Local runs only: a developer organisation and a test API key with every scope, without the
 * magic-link email (the local email adapter keeps messages in memory). Prints the key once.
 *
 *   pnpm --filter @certa/api dev:key [email]
 *
 * Sandbox and staging keys come from the real flow: Google sign-in (POST /v1/auth/google), or
 * POST /v1/sandbox/signup, then POST /v1/organisations and POST /v1/api-keys with the session.
 */
import { randomBytes } from "node:crypto";
import { loadConfig } from "@certa/config";
import { createDb } from "@certa/db";
import { audit, modeOf, newApiKey } from "@certa/platform";

const config = loadConfig();
if (config.env !== "local") {
  console.error(`dev:key is for local runs only (CERTA_ENV is ${config.env}).`);
  process.exit(1);
}
const email = process.argv[2] ?? "dev@certa.local";
const db = createDb(config.databaseUrl);
const mode = modeOf(config.env);
const user = await db.appUser.upsert({ where: { email }, update: {}, create: { email } });
const org = await db.organisation.create({
  data: {
    name: `Local dev ${new Date().toISOString().slice(0, 16)}`,
    mode,
    partnerId: `0x${randomBytes(32).toString("hex")}`,
  },
});
await db.member.create({ data: { organisationId: org.id, userId: user.id, role: "owner" } });
const key = newApiKey(mode);
const row = await db.apiKey.create({
  data: {
    organisationId: org.id,
    name: "dev:key",
    prefix: key.prefix,
    hash: key.hash,
    mode,
    scopes: ["read", "quote", "lock", "admin"],
    createdBy: user.id,
  },
});
await audit(db, { actor: `user:${email}` }, "api_key.created", `api_key:${row.id}`, {
  after: { name: row.name, scopes: row.scopes, prefix: row.prefix, via: "dev:key" },
});
await db.$disconnect();
console.log(key.secret);
