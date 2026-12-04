"use server";

import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { apiUrl, clientFor, storeKey } from "../../lib/certa";
import { explainError, formError, type UiError } from "../../lib/errors";
import { keyInfo, safeNext } from "../../lib/format";
import { visitorIp } from "../../lib/google";
import { sandboxSignup } from "../../lib/signup";

export interface SignInState {
  error: UiError | null;
}

/** Check a pasted key with a cheap call (GET /v1/limits), then keep it in the cookie. */
export async function signInWithKey(_prev: SignInState, form: FormData): Promise<SignInState> {
  const key = String(form.get("apiKey") ?? "").trim();
  const next = safeNext(String(form.get("next") ?? ""));
  const info = keyInfo(key);
  if (!info) {
    return {
      error: formError(
        "That does not look like a whole API key. It starts with sk_test_ and has about 50 characters.",
        "apiKey",
      ),
    };
  }
  if (info.mode !== "test") {
    return {
      error: formError(
        "This dashboard runs on the sandbox. Paste an sk_test_ key; live keys are not accepted here.",
        "apiKey",
      ),
    };
  }
  try {
    await clientFor(key).limits.get();
  } catch (e) {
    const err = explainError(e);
    if (err.code === "UNAUTHORIZED") {
      return {
        error: {
          ...err,
          title: "Key not recognised",
          hint: "The sandbox API does not know this key: it may be revoked, mistyped or from another sandbox.",
        },
      };
    }
    return { error: err };
  }
  await storeKey(key);
  redirect(next);
}

export interface SignUpState {
  error: UiError | null;
  /** The new key, shown once. It is already stored in the cookie. */
  secret: string | null;
  organisationName: string | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Create a sandbox organisation and key (POST /v1/sandbox/signup), then sign in with it. The
 * visitor's address goes with it, so the API's per-address limit counts visitors, not this
 * server.
 */
export async function signUp(_prev: SignUpState, form: FormData): Promise<SignUpState> {
  const email = String(form.get("email") ?? "").trim();
  const company = String(form.get("company") ?? "").trim();
  const fail = (error: UiError): SignUpState => ({ error, secret: null, organisationName: null });
  if (!EMAIL.test(email)) return fail(formError("Enter a valid email address.", "email"));
  if (!company) return fail(formError("Enter your company's name.", "company"));
  if (company.length > 120)
    return fail(formError("Keep the company name under 120 characters.", "company"));
  try {
    const account = await sandboxSignup(
      apiUrl(),
      { email, organisationName: company },
      { idempotencyKey: randomUUID(), forwardedFor: visitorIp(await headers()) },
    );
    const secret = account.apiKey.secret;
    if (!secret) {
      return fail(formError("The sandbox did not return a key. Create the sandbox account again."));
    }
    await storeKey(secret);
    return { error: null, secret, organisationName: company };
  } catch (e) {
    console.error("[partners] sandbox sign-up failed:", e);
    return fail(explainError(e));
  }
}
