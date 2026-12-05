/**
 * API keys (decision P2): `sk_test_` keys in local, sandbox and staging (Arc testnet),
 * `sk_live_` keys in production only. A key never works in the other mode's environment.
 */
import { randomToken, sha256 } from "./secrets.js";

export type Mode = "test" | "live";
export const SCOPES = ["read", "quote", "lock", "admin"] as const;
export type Scope = (typeof SCOPES)[number];
export const ROLES = ["owner", "admin", "developer", "viewer"] as const;
export type Role = (typeof ROLES)[number];

/** The one mode an environment serves. */
export const modeOf = (env: string): Mode => (env === "production" ? "live" : "test");

/** What a member may do, by role. */
export const scopesOfRole: Record<Role, readonly Scope[]> = {
  owner: SCOPES,
  admin: SCOPES,
  developer: ["read", "quote", "lock"],
  viewer: ["read"],
};

export interface NewKey {
  /** Shown once to the user, never stored. */
  secret: string;
  prefix: string;
  hash: string;
}

export function newApiKey(mode: Mode): NewKey {
  const secret = `sk_${mode}_${randomToken(40)}`;
  return { secret, prefix: secret.slice(0, 12), hash: sha256(secret) };
}

/** The mode a key claims by its prefix, or null if it is not shaped like a WeaveOS key. */
export function keyMode(secret: string): Mode | null {
  const m = /^sk_(test|live)_[A-Za-z0-9]{32,}$/.exec(secret);
  return m ? (m[1] as Mode) : null;
}

/** A customer token for the Lock button widget (Phase 5, X9): `ct_test_…`, never stored. */
export function newCustomerToken(mode: Mode): NewKey {
  const secret = `ct_${mode}_${randomToken(40)}`;
  return { secret, prefix: secret.slice(0, 12), hash: sha256(secret) };
}

/** The mode a customer token claims by its prefix, or null if it is not shaped like one. */
export function customerTokenMode(secret: string): Mode | null {
  const m = /^ct_(test|live)_[A-Za-z0-9]{32,}$/.exec(secret);
  return m ? (m[1] as Mode) : null;
}
