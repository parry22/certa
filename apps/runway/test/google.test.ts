import { describe, expect, it } from "vitest";
import {
  authorizationUrl,
  challengeOf,
  decodeFlow,
  encodeFlow,
  exchangeCode,
  googleClient,
  newFlow,
  sameState,
  visitorIp,
} from "../lib/google";

const client = { clientId: "id.apps.googleusercontent.com", clientSecret: "test-secret" };
const ORIGIN = "http://localhost:3001";

/** An unsigned token with this payload: the app only reads the nonce, the API verifies. */
const idToken = (payload: object) =>
  `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

describe("Google sign-in flow", () => {
  it("is on only with both the client id and secret", () => {
    expect(googleClient({ GOOGLE_CLIENT_ID: "a" })).toBeNull();
    expect(googleClient({ GOOGLE_CLIENT_ID: " a ", GOOGLE_CLIENT_SECRET: "b" })).toEqual({
      clientId: "a",
      clientSecret: "b",
    });
  });

  it("uses PKCE S256 (RFC 7636's example) and asks only for openid email", () => {
    expect(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
    const flow = newFlow("/keys");
    const u = new URL(authorizationUrl(client, ORIGIN, flow));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: client.clientId,
      redirect_uri: "http://localhost:3001/auth/google/callback",
      response_type: "code",
      scope: "openid email",
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: challengeOf(flow.verifier),
      code_challenge_method: "S256",
    });
    expect(u.searchParams.has("client_secret")).toBe(false);
  });

  it("keeps the flow in a cookie and refuses a tampered one or another state", () => {
    const flow = newFlow("/overview");
    expect(decodeFlow(encodeFlow(flow))).toEqual(flow);
    expect(decodeFlow("not-json")).toBeNull();
    expect(decodeFlow(Buffer.from('{"state":"x"}').toString("base64url"))).toBeNull();
    expect(decodeFlow(undefined)).toBeNull();
    expect(sameState(flow.state, flow.state)).toBe(true);
    expect(sameState(newFlow("/").state, flow.state)).toBe(false);
    expect(sameState(null, flow.state)).toBe(false);
  });

  it("exchanges the code with the verifier and checks the nonce", async () => {
    const flow = newFlow("/keys");
    let sent: URLSearchParams | undefined;
    const fetchOk = (async (_url: string, init: RequestInit) => {
      sent = init.body as URLSearchParams;
      return Response.json({ id_token: idToken({ nonce: flow.nonce }) });
    }) as unknown as typeof fetch;
    expect(await exchangeCode(client, ORIGIN, "code-1", flow, fetchOk)).toBe(
      idToken({ nonce: flow.nonce }),
    );
    expect(Object.fromEntries(sent!)).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: "http://localhost:3001/auth/google/callback",
      code_verifier: flow.verifier,
    });

    const otherNonce = (async () =>
      Response.json({ id_token: idToken({ nonce: "other" }) })) as unknown as typeof fetch;
    await expect(exchangeCode(client, ORIGIN, "c", flow, otherNonce)).rejects.toThrow(
      /not for this sign-in/,
    );
    const refused = (async () =>
      Response.json({ error: "invalid_grant" }, { status: 400 })) as unknown as typeof fetch;
    await expect(exchangeCode(client, ORIGIN, "c", flow, refused)).rejects.toThrow(
      /400 invalid_grant/,
    );
  });

  it("forwards one well-formed visitor address", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(visitorIp(h({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(visitorIp(h({ "x-forwarded-for": "nope", "x-real-ip": "2001:db8::1" }))).toBe(
      "2001:db8::1",
    );
    expect(visitorIp(h({}))).toBeNull();
  });
});
