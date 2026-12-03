/**
 * Hashing, random tokens and authenticated encryption for secrets the services must read back
 * (webhook signing secrets, sandbox wallet keys). Passwords and API keys are only ever hashed.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** `length` random base62 characters (unbiased: bytes ≥ 248 are dropped). */
export function randomToken(length = 40): string {
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < 248 && out.length < length) out += BASE62[b % 62];
    }
  }
  return out;
}

/** AES-256-GCM. Sealed form: `v1.<iv>.<tag>.<ciphertext>`, each base64url. */
export class SecretBox {
  readonly #key: Buffer;
  constructor(keyHex: string) {
    if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
      throw new Error("The encryption key must be 32 bytes as 64 hex characters");
    }
    this.#key = Buffer.from(keyHex, "hex");
  }

  seal(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.#key, iv);
    const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    const parts = [iv, c.getAuthTag(), ct].map((b) => b.toString("base64url"));
    return `v1.${parts.join(".")}`;
  }

  open(sealed: string): string {
    const [v, iv, tag, ct] = sealed.split(".");
    if (v !== "v1" || !iv || !tag || ct === undefined) throw new Error("Not a sealed secret");
    const d = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  }
}

/**
 * A public, well-known key for local development only, like anvil's test keys. Anything
 * sealed with it is readable by anyone with the repo.
 */
export const LOCAL_ENCRYPTION_KEY =
  "6c6f63616c2d6f6e6c792d636572746100000000000000000000000000000000";

/** CERTA_ENCRYPTION_KEY, required outside `local` (an empty value counts as unset). */
export function secretBoxFor(env: string, key: string | undefined): SecretBox {
  if (key) return new SecretBox(key);
  if (env === "local") return new SecretBox(LOCAL_ENCRYPTION_KEY);
  throw new Error(
    `CERTA_ENCRYPTION_KEY is required in ${env} (32 bytes as hex: openssl rand -hex 32).`,
  );
}
