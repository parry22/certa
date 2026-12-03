"use server";

import { redirect } from "next/navigation";
import { call, googleSession, sessionClient, storeOrganisation } from "../../../lib/certa";
import { formError, type UiError } from "../../../lib/errors";
import { safeNext } from "../../../lib/format";
import { isUuid } from "../../../lib/validate";

const field = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

/** Act in one of the user's organisations: it must be theirs (the API says which are). */
export async function chooseOrganisation(form: FormData): Promise<void> {
  const g = await googleSession();
  if (!g) redirect("/sign-in?reason=expired");
  const id = field(form, "id");
  if (!g.me.organisations.some((o) => o.id === id)) redirect("/sign-in/organisation");
  await storeOrganisation(id);
  redirect(safeNext(field(form, "next")));
}

export interface NewOrganisationState {
  error: UiError | null;
}

/**
 * Create the partner organisation (test mode: this is the sandbox API), with the signed-in
 * user as owner, then act in it. The form's Idempotency-Key makes a double submit one
 * organisation.
 */
export async function createOrganisation(
  _prev: NewOrganisationState,
  form: FormData,
): Promise<NewOrganisationState> {
  const g = await googleSession();
  if (!g) redirect("/sign-in?reason=expired");
  const name = field(form, "company");
  const idempotencyKey = field(form, "idempotencyKey");
  if (!name) return { error: formError("Enter your company's name.", "company") };
  if (name.length > 120) {
    return { error: formError("Keep the company name under 120 characters.", "company") };
  }
  if (!isUuid(idempotencyKey)) return { error: formError("Reload the page and try again.") };
  const r = await call(() =>
    sessionClient(g.token).account.createOrganisation({ name }, { idempotencyKey }),
  );
  if (!r.ok) return { error: r.error };
  await storeOrganisation(r.data.id);
  redirect(safeNext(field(form, "next")));
}
