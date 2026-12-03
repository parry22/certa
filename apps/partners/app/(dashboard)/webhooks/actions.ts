"use server";

import { revalidatePath } from "next/cache";
import type { EventType } from "@certa-fx/sdk";
import { call, requireSession } from "../../../lib/certa";
import { formError, type UiError } from "../../../lib/errors";
import { isEventType } from "../../../lib/events";
import { isUuid } from "../../../lib/validate";

export interface SecretState {
  error: UiError | null;
  /** The signing secret, shown once. */
  secret: string | null;
  url: string | null;
}

const NONE = { error: null, secret: null, url: null } satisfies SecretState;
const field = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

/** POST /v1/webhooks: the signing secret comes back once. */
export async function createWebhook(_prev: SecretState, form: FormData): Promise<SecretState> {
  const fail = (error: UiError): SecretState => ({ ...NONE, error });
  const url = field(form, "url");
  const description = field(form, "description");
  const events = form.getAll("events").map(String).filter(isEventType) as EventType[];
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
  } catch {
    return fail(
      formError("Enter the full URL of your endpoint, like https://example.com/webhooks.", "url"),
    );
  }
  if (events.length === 0) return fail(formError("Pick at least one event.", "events"));
  if (description.length > 200)
    return fail(formError("Keep the description under 200 characters.", "description"));
  const { certa } = await requireSession();
  const r = await call(() =>
    certa.webhooks.create({ url, events, ...(description ? { description } : {}) }),
  );
  if (!r.ok) return fail(r.error);
  revalidatePath("/webhooks");
  return { error: null, secret: r.data.secret, url: r.data.url };
}

/** POST /v1/webhooks/{id}/rotate-secret: a new secret, shown once. */
export async function rotateSecret(_prev: SecretState, form: FormData): Promise<SecretState> {
  const id = field(form, "id");
  if (!isUuid(id)) return { ...NONE, error: formError("Unknown endpoint.") };
  const { certa } = await requireSession();
  const r = await call(() => certa.webhooks.rotateSecret(id));
  if (!r.ok) return { ...NONE, error: r.error };
  return { error: null, secret: r.data.secret, url: r.data.url };
}

export interface DeleteState {
  error: UiError | null;
}

/** DELETE /v1/webhooks/{id}. */
export async function deleteWebhook(_prev: DeleteState, form: FormData): Promise<DeleteState> {
  const id = field(form, "id");
  if (!isUuid(id)) return { error: formError("Unknown endpoint.") };
  const { certa } = await requireSession();
  const r = await call(() => certa.webhooks.delete(id));
  if (!r.ok) return { error: r.error };
  revalidatePath("/webhooks");
  return { error: null };
}
