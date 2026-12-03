"use server";

import { revalidatePath } from "next/cache";
import type { Scope } from "@certa-fx/sdk";
import { call, canManageKeys, requireSession } from "../../../lib/certa";
import { formError, type UiError } from "../../../lib/errors";
import { isUuid } from "../../../lib/validate";
import { KEY_SCOPES } from "./scopes";

export interface NewKeyState {
  error: UiError | null;
  /** The new key's secret, shown once. */
  secret: string | null;
  name: string | null;
}

const NONE: NewKeyState = { error: null, secret: null, name: null };
const field = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

/** Only a Google session with the owner or admin role; a key-based sign-in never gets here. */
async function manager() {
  const s = await requireSession();
  return canManageKeys(s) ? s : null;
}

const NOT_ALLOWED = formError(
  "Creating and revoking keys needs a Google sign-in with the owner or admin role.",
);

/** POST /v1/api-keys: the secret comes back once and is never stored here. */
export async function createKey(_prev: NewKeyState, form: FormData): Promise<NewKeyState> {
  const fail = (error: UiError): NewKeyState => ({ ...NONE, error });
  const s = await manager();
  if (!s) return fail(NOT_ALLOWED);
  const name = field(form, "name");
  const known = new Set<string>(KEY_SCOPES.map((k) => k.scope));
  const scopes = [...new Set(form.getAll("scopes").map(String))].filter((x) =>
    known.has(x),
  ) as Scope[];
  if (!name) return fail(formError("Name the key, for example after the server using it.", "name"));
  if (name.length > 100) return fail(formError("Keep the name under 100 characters.", "name"));
  if (scopes.length === 0) return fail(formError("Pick at least one scope.", "scopes"));
  const r = await call(() => s.certa.apiKeys.create({ name, scopes }));
  if (!r.ok) return fail(r.error);
  revalidatePath("/keys");
  return { error: null, secret: r.data.secret, name: r.data.name };
}

export interface RevokeState {
  error: UiError | null;
}

/** DELETE /v1/api-keys/{id}: the key stops working at once. */
export async function revokeKey(_prev: RevokeState, form: FormData): Promise<RevokeState> {
  const s = await manager();
  if (!s) return { error: NOT_ALLOWED };
  const id = field(form, "id");
  if (!isUuid(id)) return { error: formError("Unknown key.") };
  const r = await call(() => s.certa.apiKeys.revoke(id));
  if (!r.ok) return { error: r.error };
  revalidatePath("/keys");
  return { error: null };
}
