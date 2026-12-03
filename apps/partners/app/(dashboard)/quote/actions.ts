"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { Quote } from "@certa-fx/sdk";
import { call, requireSession } from "../../../lib/certa";
import { formError, type UiError } from "../../../lib/errors";
import { FACTS } from "../../../lib/facts";
import { parseMarkupBps, parseTenor, parseUsdcNotional } from "../../../lib/format";
import { isAddress, isUuid, parseReference } from "../../../lib/validate";

export interface QuoteState {
  error: UiError | null;
  quote: Quote | null;
  markupBps: number;
  tenorSeconds: number;
  /** One Idempotency-Key per quote, so a repeated "Lock" click locks once. */
  lockKey: string | null;
}

const field = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

/** POST /v1/quotes for a customer, with the partner's markup. */
export async function requestQuote(prev: QuoteState, form: FormData): Promise<QuoteState> {
  const fail = (error: UiError): QuoteState => ({ ...prev, error, quote: null, lockKey: null });
  const customerId = field(form, "customerId");
  const side = field(form, "side");
  if (!isUuid(customerId)) return fail(formError("Pick a customer.", "customerId"));
  if (side !== "sell_base" && side !== "buy_base")
    return fail(formError("Pick a direction.", "side"));
  const amount = parseUsdcNotional(field(form, "amount"), BigInt(FACTS.maxPerLockMinor));
  if (!amount.ok) return fail(formError(amount.error, "amount"));
  const tenor = parseTenor(field(form, "tenorCount"), field(form, "tenorUnit"), {
    minSeconds: FACTS.minTenorSeconds,
    maxSeconds: FACTS.maxTenorSeconds,
  });
  if (!tenor.ok) return fail(formError(tenor.error, "tenor"));
  // Quote for the sandbox wallet when there is one: managed locks sign with it.
  const wallet = field(form, "wallet");
  if (wallet && !isAddress(wallet)) return fail(formError("Unknown wallet.", "wallet"));
  const markup = parseMarkupBps(field(form, "markupBps"));
  if (!markup.ok) return fail(formError(markup.error, "markupBps"));

  const { certa } = await requireSession();
  const r = await call(() =>
    certa.quotes.create({
      pair: "USDC/EURC",
      side,
      usdcNotional: amount.minor.toString(),
      tenorSeconds: tenor.seconds,
      customerId,
      ...(wallet ? { wallet } : {}),
      markupBps: markup.bps,
    }),
  );
  if (!r.ok) return fail(r.error);
  return {
    error: null,
    quote: r.data,
    markupBps: markup.bps,
    tenorSeconds: tenor.seconds,
    lockKey: crypto.randomUUID(),
  };
}

export interface LockState {
  error: UiError | null;
}

/**
 * POST /v1/locks with execution: managed (sandbox), then open the lock. An optional
 * `reference` (your label for the lock) is trimmed and checked; empty sends none.
 */
export async function lockQuote(_prev: LockState, form: FormData): Promise<LockState> {
  const quoteId = field(form, "quoteId");
  const lockKey = field(form, "lockKey");
  if (!isUuid(quoteId) || !isUuid(lockKey)) return { error: formError("Get a new quote first.") };
  const ref = parseReference(field(form, "reference"));
  if (!ref.ok) return { error: formError(ref.error, "reference") };
  const { certa } = await requireSession();
  const r = await call(() =>
    certa.locks.create(
      { quoteId, execution: "managed", ...(ref.reference ? { reference: ref.reference } : {}) },
      { idempotencyKey: lockKey },
    ),
  );
  if (!r.ok) return { error: r.error };
  revalidatePath("/locks");
  revalidatePath("/overview");
  redirect(`/locks/${r.data.id}?created=1`);
}

export interface ActivateState {
  error: UiError | null;
  /** The payout address now active on the sandbox's FeeRouter. */
  payout: string | null;
}

/**
 * POST /v1/sandbox/partner/activate: activate the organisation's payout address on the
 * sandbox's own FeeRouter so markups work. Only a local API run with CERTA_DEPLOYMENT=sandbox
 * can do this; elsewhere the API answers NOT_AVAILABLE_IN_MODE.
 */
export async function activateMarkup(_prev: ActivateState): Promise<ActivateState> {
  const { certa } = await requireSession();
  const r = await call(() => certa.sandbox.activatePartner());
  if (!r.ok) return { error: r.error, payout: null };
  return { error: null, payout: r.data.payout };
}
