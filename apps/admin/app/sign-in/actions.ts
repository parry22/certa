"use server";

import { redirect } from "next/navigation";
import { listUnreviewedRuns } from "../../lib/admin-api";
import { safeNext } from "../../lib/cookies";
import { storeSession } from "../../lib/session";

export interface SignInState {
  error: string | null;
  /** The name as typed, so a failed attempt keeps it. Never the token. */
  name: string;
}

/** A bearer token is printable ASCII with no spaces. */
const TOKEN_SHAPE = /^[\x21-\x7e]{8,4096}$/;

export async function signIn(_prev: SignInState, form: FormData): Promise<SignInState> {
  const name = String(form.get("name") ?? "").trim();
  const token = String(form.get("token") ?? "").trim();
  const next = safeNext(form.get("next"));

  if (name === "") {
    return { name, error: "Enter your name. It is recorded on every review you sign off." };
  }
  if (name.length > 200) return { name, error: "Use a name of at most 200 characters." };
  if (token === "") return { name, error: "Paste the admin token (ADMIN_API_TOKEN)." };
  if (!TOKEN_SHAPE.test(token)) {
    return {
      name,
      error: "That does not look like the admin token: it should be one line with no spaces.",
    };
  }

  // Check the token against the API before keeping it.
  const check = await listUnreviewedRuns(token);
  if (!check.ok) {
    return {
      name,
      error:
        check.error.reason === "unauthorized"
          ? "The API refused that token. Check you copied all of ADMIN_API_TOKEN for this environment."
          : check.error.message,
    };
  }

  await storeSession({ token, actor: name });
  redirect(next);
}
