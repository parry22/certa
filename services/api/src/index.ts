import { loadConfig } from "@certa/config";
import { createDb, pingDb } from "@certa/db";
import { createRedis, onShutdown, pingRedis } from "@certa/runtime";
import { buildApi } from "./app.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
const redis = createRedis(config.redisUrl);
const app = buildApi({
  config,
  checks: { db: () => pingDb(db), redis: () => pingRedis(redis) },
  logger: true,
});

onShutdown(app.log, async () => {
  await app.close();
  await db.$disconnect();
  redis.disconnect();
});

await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT ?? 4000) });
