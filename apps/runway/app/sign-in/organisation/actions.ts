"use server";
/**
 * After Google sign-in: act in one of the user's organisations, or create the first one with
 * its company set up at once (as a sandbox sign-up does).
 */
import { redirect } from "next/navigation";
import { googleSession, sessionClient, storeOrganisation } from "../../../lib/certa";
import { COUNTRIES, setUpCompany } from "../../../lib/company";
import { appError, toUserError } from "../../../lib/errors";
import { safeNext } from "../../../lib/next-path";
import type { UserError } from "../../../lib/types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};

/** It must be one of theirs: the API says which are. */
export async function chooseOrganisation(form: FormData): Promise<void> {
  const g = await googleSession();
  if (!g) redirect("/sign-in?reason=expired");
  const id = field(form, "id");
  if (!g.me.organisations.some((o) => o.id === id)) redirect("/sign-in/organisation");
  await storeOrganisation(id);
  redirect(safeNext(field(form, "next")));
}

export interface NewOrganisationState {
  error?: UserError;
}

/**
 * Create the organisation (test mode: this is the sandbox API) with the user as owner, then
 * its company. The form's Idempotency-Key makes a double submit one organisation.
 */
export async function createOrganisation(
  _prev: NewOrganisationState,
  form: FormData,
): Promise<NewOrganisationState> {
  const g = await googleSession();
  if (!g) redirect("/sign-in?reason=expired");
  const name = field(form, "company");
  const country = field(form, "country");
  const idempotencyKey = field(form, "idempotencyKey");
  if (!name || name.length > 100) {
    return {
      error: appError("INVALID_COMPANY", "Check the company name", "Enter 1 to 100 characters."),
    };
  }
  if (!COUNTRIES.some(([c]) => c === country)) {
    return {
      error: appError("INVALID_COUNTRY", "Pick a country", "Choose the company's country."),
    };
  }
  if (!UUID_RE.test(idempotencyKey)) {
    return {
      error: appError("INVALID_REQUEST", "Invalid request", "Reload the page and try again."),
    };
  }
  let orgId: string;
  try {
    orgId = (await sessionClient(g.token).account.createOrganisation({ name }, { idempotencyKey }))
      .id;
  } catch (e) {
    return { error: toUserError(e) };
  }
  await storeOrganisation(orgId);
  try {
    await setUpCompany(sessionClient(g.token, orgId), { name, country });
  } catch (e) {
    // The organisation exists; the account page offers the company set-up again.
    console.error("[runway] company set-up after sign-in failed:", e);
    redirect("/account");
  }
  redirect(safeNext(field(form, "next")));
}
