"use server";

import { randomUUID } from "node:crypto";
import {
  isIdempotencyKey,
  payloadFromForm,
  submitInterest,
  type InterestState,
} from "../../lib/interest";

/** The demo / waitlist form's action: records the request through the API (W8). */
export async function requestInterest(
  _prev: InterestState,
  form: FormData,
): Promise<InterestState> {
  const payload = payloadFromForm(form);
  if ("error" in payload) return { status: "error", message: payload.error };
  // The browser sends one key per submission (kept for a retry); generate one if it did not.
  const sentKey = form.get("idempotencyKey");
  return submitInterest(payload, {
    apiUrl: process.env.CERTA_API_URL || "http://127.0.0.1:4000",
    idempotencyKey: isIdempotencyKey(sentKey) ? sentKey : randomUUID(),
  });
}
