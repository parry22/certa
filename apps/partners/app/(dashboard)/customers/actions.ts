"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { apiUrl, call, requireSession } from "../../../lib/certa";
import { formError, type UiError } from "../../../lib/errors";
import { FACTS } from "../../../lib/facts";
import { faucetSentLine, widgetScript, widgetSnippet } from "../../../lib/format";
import { isAddress, isUuid, parseCountry, parseOrigin, parseTtl } from "../../../lib/validate";

export interface FormState {
  error: UiError | null;
  /** A short success line. */
  done?: string | null;
}

const field = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

/** POST /v1/customers, then open the new customer. */
export async function createCustomer(_prev: FormState, form: FormData): Promise<FormState> {
  const name = field(form, "name");
  const country = parseCountry(field(form, "country"));
  const externalId = field(form, "externalId");
  const wallet = field(form, "wallet");
  const managed = form.get("managedWallet") === "on";
  if (!name || name.length > 200) return { error: formError("Enter the customer's name.", "name") };
  if (!country.ok) return { error: formError(country.error, "country") };
  if (externalId.length > 200) {
    return { error: formError("Keep your reference under 200 characters.", "externalId") };
  }
  if (wallet && !isAddress(wallet)) {
    return { error: formError("A wallet is 0x followed by 40 hex characters.", "wallet") };
  }
  if (!wallet && !managed) {
    return {
      error: formError(
        "Give the customer a wallet, or let the sandbox create one for managed locks.",
        "wallet",
      ),
    };
  }
  const { certa } = await requireSession();
  const r = await call(() =>
    certa.customers.create({
      name,
      country: country.country,
      ...(externalId ? { externalId } : {}),
      wallets: wallet ? [wallet] : [],
      managedWallet: managed,
    }),
  );
  if (!r.ok) return { error: r.error };
  revalidatePath("/customers");
  redirect(`/customers/${r.data.id}?created=1`);
}

/** POST /v1/customers/{id}/kyb. */
export async function startKyb(_prev: FormState, form: FormData): Promise<FormState> {
  const id = field(form, "customerId");
  const company = field(form, "company");
  const country = parseCountry(field(form, "country"));
  if (!isUuid(id)) return { error: formError("Unknown customer.") };
  if (!company) return { error: formError("Enter the company's registered name.", "company") };
  if (!country.ok) return { error: formError(country.error, "country") };
  const { certa } = await requireSession();
  const r = await call(() => certa.customers.startKyb(id, { company, country: country.country }));
  if (!r.ok) return { error: r.error };
  revalidatePath(`/customers/${id}`);
  return { error: null, done: `Checks started: ${r.data.status.replace("_", " ")}.` };
}

/**
 * POST /v1/sandbox/faucet: test USDC for the customer's wallet, and test EURC only when asked
 * (only buy_base locks deliver EURC). The line says what the faucet actually sent.
 */
export async function fundWallet(_prev: FormState, form: FormData): Promise<FormState> {
  const id = field(form, "customerId");
  const eurc = form.get("eurc") === "on";
  if (!isUuid(id)) return { error: formError("Unknown customer.") };
  const { certa } = await requireSession();
  const r = await call(() => certa.sandbox.faucet({ customerId: id, ...(eurc ? { eurc } : {}) }));
  if (!r.ok) return { error: r.error };
  return { error: null, done: faucetSentLine(r.data) };
}

export interface TokenState {
  error: UiError | null;
  token: string | null;
  expiresAt: string | null;
  snippet: string | null;
}

/** POST /v1/customer-tokens: a short-lived token for the Lock button, shown once. */
export async function createToken(_prev: TokenState, form: FormData): Promise<TokenState> {
  const fail = (error: UiError): TokenState => ({
    error,
    token: null,
    expiresAt: null,
    snippet: null,
  });
  const id = field(form, "customerId");
  const origin = parseOrigin(field(form, "origin"));
  const ttl = parseTtl(field(form, "ttlSeconds"));
  if (!isUuid(id)) return fail(formError("Unknown customer."));
  if (!origin.ok) return fail(formError(origin.error, "origin"));
  if (!ttl.ok) return fail(formError(ttl.error, "ttlSeconds"));
  const { certa } = await requireSession();
  const r = await call(() =>
    certa.customerTokens.create({ customerId: id, origin: origin.origin, ttlSeconds: ttl.seconds }),
  );
  if (!r.ok) return fail(r.error);
  return {
    error: null,
    token: r.data.token,
    expiresAt: r.data.expiresAt,
    snippet: widgetSnippet({
      script: widgetScript(),
      apiUrl: apiUrl(),
      token: r.data.token,
      customerId: id,
      counterparty: FACTS.name,
    }),
  };
}
