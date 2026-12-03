import { ConfigError, loadConfig, type CertaConfig } from "@certa/config";

export type RiskLimits =
  | { ok: true; env: string; chain: string; risk: CertaConfig["risk"] }
  | { ok: false; message: string };

/**
 * The risk limits configured for this environment (CERTA_ENV), from @certa/config. The
 * console never connects to the database or Redis; the config schema requires their URLs, so
 * placeholders stand in when they are unset here.
 */
export function riskLimits(): RiskLimits {
  try {
    const config = loadConfig({
      ...process.env,
      DATABASE_URL: process.env.DATABASE_URL || "postgresql://unused-by-admin-console",
      REDIS_URL: process.env.REDIS_URL || "redis://unused-by-admin-console",
    });
    return { ok: true, env: config.env, chain: config.chain.name, risk: config.risk };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof ConfigError
          ? `The config for this environment does not load: ${err.message}`
          : "The config for this environment does not load.",
    };
  }
}
