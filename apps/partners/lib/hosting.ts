/**
 * Settings that differ between a local run and the hosted dashboard (Vercel). Locally the
 * development ports are sensible defaults; on a hosted deployment a missing URL must fail
 * loudly instead of quietly pointing the dashboard (or Google's redirect) at localhost.
 */

/** True on Vercel, which sets VERCEL=1 in every build and function. */
export const isHosted = (env: Record<string, string | undefined> = process.env): boolean =>
  Boolean(env.VERCEL?.trim());

export class MissingSettingError extends Error {}

/**
 * A base URL from a setting, without trailing slashes. Unset or blank: the local default, or
 * an error when hosted. Pass the value itself (`process.env.NEXT_PUBLIC_X`), not a lookup by
 * name, so Next can inline NEXT_PUBLIC_ values at build time.
 */
export function configuredUrl(
  name: string,
  value: string | undefined,
  localDefault: string,
  hosted: boolean = isHosted(),
): string {
  const v = value?.trim();
  if (v) return v.replace(/\/+$/, "");
  if (hosted) {
    throw new MissingSettingError(
      `${name} is not set. The hosted dashboard needs it; it never falls back to ${localDefault}.`,
    );
  }
  return localDefault;
}

/**
 * The @certa/config environment the dashboard's facts come from (limits, chain, explorer).
 * CERTA_ENV when set; otherwise "sandbox" when hosted (the dashboard only talks to the sandbox
 * API, on Arc testnet) and "local" on a developer's machine.
 */
export function factsEnv(env: Record<string, string | undefined> = process.env): string {
  const set = env.CERTA_ENV?.trim();
  if (set) return set;
  return isHosted(env) ? "sandbox" : "local";
}
