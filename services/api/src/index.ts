import { loadConfig } from "@certa/config";
import { createAdapters } from "@certa/adapters";
import { createDb, pingDb } from "@certa/db";
import { createHealthRedis, onShutdown, pingRedis } from "@certa/runtime";
import { buildApi } from "./app.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
// Health-check client: fails fast while Redis is down instead of queueing the ping.
const redis = createHealthRedis(config.redisUrl);
const app = buildApi({
  config,
  adapters: createAdapters(config),
  checks: { db: () => pingDb(db), redis: () => pingRedis(redis) },
  logger: true,
});

onShutdown(app.log, async () => {
  await app.close();
  await db.$disconnect();
  redis.disconnect();
});

await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT ?? 4000) });
