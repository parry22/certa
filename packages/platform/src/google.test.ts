/**
 * Google ID token checks, with a locally generated RSA key standing in for Google's (no
 * network): signature, algorithm, issuer, audience, expiry, age and the verified address.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type CryptoKey,
  type JWTPayload,
} from "jose";
import { AuthError } from "./auth.js";
import { GoogleIdTokens, GoogleUnavailableError, googleClientIds } from "./google.js";

const CLIENT = "123-abc.apps.googleusercontent.com";
const NOW = new Date("2026-12-03T12:00:00Z");
const nowS = NOW.getTime() / 1000;

let google: CryptoKey;
let stranger: CryptoKey;
let verifier: GoogleIdTokens;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  google = pair.privateKey;
  stranger = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  verifier = new GoogleIdTokens({
    clientIds: [CLIENT, "other.apps.googleusercontent.com"],
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
});

function token(claims: JWTPayload = {}, opts: { key?: CryptoKey; kid?: string } = {}) {
  return new SignJWT({
    iss: "https://accounts.google.com",
    aud: CLIENT,
    sub: "1098765",
    email: "Ada@Example.com",
    email_verified: true,
    iat: nowS - 60,
    exp: nowS + 3_540,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: opts.kid ?? "k1" })
    .sign(opts.key ?? google);
}

async function refusal(t: string): Promise<AuthError> {
  const e = await verifier.verify(t, NOW).catch((x: unknown) => x);
  expect(e).toBeInstanceOf(AuthError);
  expect((e as AuthError).code).toBe("UNAUTHORIZED");
  return e as AuthError;
}

describe("GoogleIdTokens", () => {
  it("accepts a token Google signed for our client, with the address lower-cased", async () => {
    expect(await verifier.verify(await token(), NOW)).toEqual({
      email: "ada@example.com",
      subject: "1098765",
    });
    // Either issuer spelling, any of the configured clients, email_verified as a string.
    const alt = await token({
      iss: "accounts.google.com",
      aud: "other.apps.googleusercontent.com",
      email_verified: "true",
    });
    expect((await verifier.verify(alt, NOW)).email).toBe("ada@example.com");
  });

  it("refuses a signature from another key, or an unknown key id", async () => {
    await refusal(await token({}, { key: stranger }));
    await refusal(await token({}, { kid: "unknown" }));
    const [h, p] = (await token()).split(".");
    await refusal(`${h}.${p}.`);
  });

  it("refuses another algorithm (HS256 with the public key, none)", async () => {
    const hs = await new SignJWT({ iss: "https://accounts.google.com", aud: CLIENT })
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .sign(new TextEncoder().encode("x".repeat(32)));
    await refusal(hs);
    const none = [
      Buffer.from(JSON.stringify({ alg: "none", kid: "k1" })).toString("base64url"),
      (await token()).split(".")[1],
      "",
    ].join(".");
    await refusal(none);
  });

  it("refuses the wrong issuer or audience", async () => {
    await refusal(await token({ iss: "https://evil.example" }));
    await refusal(await token({ aud: "someone-else.apps.googleusercontent.com" }));
  });

  it("refuses expired, too old and future tokens, allowing a minute of skew", async () => {
    expect((await refusal(await token({ exp: nowS - 61 }))).message).toMatch(/expired/);
    expect((await verifier.verify(await token({ exp: nowS - 30 }), NOW)).email).toBeTruthy();
    await refusal(await token({ iat: nowS - 7_200, exp: nowS + 3_600 }));
    await refusal(await token({ iat: nowS + 300 }));
    expect((await verifier.verify(await token({ iat: nowS + 30 }), NOW)).email).toBeTruthy();
    await refusal(await token({ iat: undefined }));
  });

  it("refuses an address Google has not verified, or no address", async () => {
    expect((await refusal(await token({ email_verified: false }))).message).toMatch(/verified/);
    await refusal(await token({ email_verified: undefined }));
    await refusal(await token({ email: undefined }));
  });

  it("says it could not check, rather than refusing, when the keys cannot be fetched", async () => {
    const down = new GoogleIdTokens({
      clientIds: [CLIENT],
      keys: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(down.verify(await token(), NOW)).rejects.toBeInstanceOf(GoogleUnavailableError);
  });

  it("parses GOOGLE_CLIENT_IDS", () => {
    expect(googleClientIds(undefined)).toEqual([]);
    expect(googleClientIds(" a , ,b ")).toEqual(["a", "b"]);
    expect(() => new GoogleIdTokens({ clientIds: [] })).toThrow(/client id/);
  });
});
