/**
 * Settings from the environment. Keys and tokens come only from here, never from the command
 * line, and are never printed: an error names the variable, not its value.
 */
import type { Hex } from "viem";

/** The hosted sandbox, the default target. */
export const HOSTED_SANDBOX = "https://sandbox-api.13-140-25-211.sslip.io";

export class SetupError extends Error {}

export function opt(name: string, fallback: string): string;
export function opt(name: string): string | undefined;
export function opt(name: string, fallback?: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : fallback;
}

/** A required setting; the error says what it is for. */
export function need(name: string, what: string): string {
  const v = opt(name);
  if (!v) throw new SetupError(`Set ${name}: ${what}.`);
  return v;
}

export function int(name: string, fallback: number): number {
  const v = opt(name);
  if (v === undefined) return fallback;
  if (!/^\d+$/.test(v)) throw new SetupError(`${name} must be a whole number.`);
  return Number(v);
}

export function bigintEnv(name: string, fallback: bigint): bigint {
  const v = opt(name);
  if (v === undefined) return fallback;
  if (!/^\d+$/.test(v)) throw new SetupError(`${name} must be a whole number of minor units.`);
  return BigInt(v);
}

/** A private key from the environment, checked for shape only. */
export function privateKey(name: string, what: string): Hex {
  const v = need(name, what);
  const k = v.startsWith("0x") ? v : `0x${v}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) {
    throw new SetupError(`${name} is not a 32-byte hex private key.`);
  }
  return k as Hex;
}

export function optionalPrivateKey(name: string): Hex | undefined {
  return opt(name) ? privateKey(name, "") : undefined;
}

export const apiUrl = () => opt("CERTA_API_URL", HOSTED_SANDBOX).replace(/\/+$/, "");
export const apiKey = () =>
  need("CERTA_API_KEY", "a sandbox API key (sk_test_…) of the organisation the metrics run in");

/** The run these results belong to (run-all sets it; a script run alone makes its own). */
export const runId = () => opt("METRICS_RUN_ID") ?? new Date().toISOString().replace(/[:.]/g, "-");
