import { loadConfig } from "@certa/config";
import { createAdapters } from "@certa/adapters";
import { onShutdown } from "@certa/runtime";
import { buildPricing } from "./app.js";

const config = loadConfig();
const { priceFeeds } = createAdapters(config);
const app = buildPricing({ config, priceFeeds, logger: true });

onShutdown(app.log, () => app.close());

await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT ?? 4001) });
