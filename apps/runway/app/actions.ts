"use server";
/**
 * Every API call the browser triggers goes through here. Inputs are checked again on the
 * server; results are plain data with errors in plain words.
 */
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { CertaError, type Certa } from "@certa-fx/sdk";
import { productName } from "@certa/config";
import { parseMoney } from "@certa/money";
import {
  apiUrl,
  clearSession,
  clientFor,
  getCerta,
  googleSession,
  sessionClient,
  storeKey,
} from "../lib/certa";
import { findCompany, setUpCompany, COUNTRIES } from "../lib/company";
import { appLimits, counterpartyLabel } from "../lib/config";
import { visitorIp } from "../lib/google";
import { safeNext } from "../lib/next-path";
import { sandboxSignup } from "../lib/signup";
import { appError, attempt, fail, toUserError } from "../lib/errors";
import { isAmount, movedCost } from "../lib/exit";
import { faucetBody } from "../lib/faucet";
import { checkReference } from "../lib/reference";
import { checkDrawdown, isWindowChoice, windowStartFor } from "../lib/window";
import type {
  ActionResult,
  DrawdownView,
  ExitPrice,
  ExitResult,
  FaucetView,
  QuoteInput,
  QuoteView,
  UserError,
} from "../lib/types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE = /^[\x21-\x7E]{8,255}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function signedIn(): Promise<Certa> {
  const certa = await getCerta();
  if (!certa) {
    fail("NOT_SIGNED_IN", "You are signed out", "Sign in again to continue.");
  }
  return certa;
}

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};

function checkId(id: unknown, what: string): string {
  if (typeof id !== "string" || !UUID_RE.test(id)) {
    fail("INVALID_REQUEST", `That ${what} id is not valid`, `Expected a ${what} id.`);
  }
  return id;
}

function checkKey(key: unknown): string {
  if (typeof key !== "string" || !IDEMPOTENCY_RE.test(key)) {
    fail("INVALID_REQUEST", "Invalid request", "The idempotency key is not valid.");
  }
  return key;
}

function validCountry(code: string): boolean {
  return COUNTRIES.some(([c]) => c === code);
}

// ---------------------------------------------------------------- sign-in and sign-up

export interface SignInState {
  error?: UserError;
}

/** Paste an sk_test_ key: check it with a cheap authenticated call, then store it. */
export async function signInWithKey(_prev: SignInState, form: FormData): Promise<SignInState> {
  const key = field(form, "key");
  if (!key.startsWith("sk_test_") || key.length < 20 || /\s/.test(key)) {
    return {
      error: appError(
        "INVALID_KEY",
        "That is not a sandbox key",
        "Runway Lock runs on the sandbox: paste a key that starts with sk_test_.",
      ),
    };
  }
  try {
    await clientFor(key).limits.get();
  } catch (e) {
    return { error: toUserError(e) };
  }
  await storeKey(key);
  redirect(safeNext(field(form, "next")));
}

export interface SignUpState {
  error?: UserError;
  /** The new key, shown once. It is already stored in the httpOnly cookie. */
  apiKey?: string;
  company?: { name: string; kybStatus: string } | null;
  companyError?: UserError;
}

/** Create a sandbox account, store its key, and set up the company at once. */
export async function signUpSandbox(_prev: SignUpState, form: FormData): Promise<SignUpState> {
  const email = field(form, "email");
  const name = field(form, "company");
  const country = field(form, "country");
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return { error: appError("INVALID_EMAIL", "Check the email", "Enter a valid email address.") };
  }
  if (!name || name.length > 100) {
    return {
      error: appError("INVALID_COMPANY", "Check the company name", "Enter 1 to 100 characters."),
    };
  }
  if (!validCountry(country)) {
    return {
      error: appError("INVALID_COUNTRY", "Pick a country", "Choose the company's country."),
    };
  }
  let secret: string;
  try {
    // The visitor's address (the API's 5 sign-ups an hour are per address) and a timeout.
    const account = await sandboxSignup(
      apiUrl(),
      { email, organisationName: name },
      { idempotencyKey: randomUUID(), forwardedFor: visitorIp(await headers()) },
    );
    if (!account.apiKey.secret) throw new Error("no secret in the sign-up answer");
    secret = account.apiKey.secret;
  } catch (e) {
    return { error: toUserError(e) };
  }
  await storeKey(secret);
  try {
    const company = await setUpCompany(clientFor(secret), { name, country });
    return { apiKey: secret, company: { name: company.name, kybStatus: company.kybStatus } };
  } catch (e) {
    return { apiKey: secret, company: null, companyError: toUserError(e) };
  }
}

/** Sign out: end the Google session at the API (if any), then forget the key or session. */
export async function signOut(): Promise<void> {
  const g = await googleSession().catch(() => null);
  if (g) {
    try {
      await sessionClient(g.token).account.signOut();
    } catch (e) {
      // The cookies go anyway; the API session then ends on its own (12 idle hours).
      console.error("[runway] sign-out at the API failed:", e);
    }
  }
  await clearSession();
  redirect("/");
}

// ---------------------------------------------------------------- company and faucet

export interface CompanyState {
  error?: UserError;
  done?: boolean;
}

export async function setUpCompanyAction(
  _prev: CompanyState,
  form: FormData,
): Promise<CompanyState> {
  const name = field(form, "company");
  const country = field(form, "country");
  if (!name || name.length > 200) {
    return {
      error: appError("INVALID_COMPANY", "Check the company name", "Enter 1 to 200 characters."),
    };
  }
  if (!validCountry(country)) {
    return {
      error: appError("INVALID_COUNTRY", "Pick a country", "Choose the company's country."),
    };
  }
  const r = await attempt(async () => setUpCompany(await signedIn(), { name, country }));
  return r.ok ? { done: true } : { error: r.error };
}

/** Test USDC for the company's wallet, and test EURC when `input.eurc` is true. */
export async function requestFaucet(input?: { eurc?: boolean }): Promise<ActionResult<FaucetView>> {
  return attempt(async () => {
    const certa = await signedIn();
    const company = await findCompany(certa, { remember: true });
    if (!company)
      fail("NO_COMPANY", "Set up your company first", "The faucet sends to its wallet.");
    const g = await certa.sandbox.faucet(faucetBody(company, input));
    return {
      wallet: g.wallet,
      usdc: g.usdc,
      eurc: g.eurc,
      submitted: g.submitted,
      nextAvailableAt: g.nextAvailableAt,
    };
  });
}

// ---------------------------------------------------------------- quotes and locks

export async function requestQuote(input: QuoteInput): Promise<ActionResult<QuoteView>> {
  return attempt(async () => {
    const limits = appLimits();
    if (!input || (input.side !== "sell_base" && input.side !== "buy_base")) {
      fail("INVALID_REQUEST", "Pick a direction", "Choose which token you deliver.");
    }
    let minor: bigint;
    try {
      minor = parseMoney(String(input.amount ?? "").trim(), "USDC").minor;
    } catch {
      fail("INVALID_AMOUNT", "That amount is not valid", "Enter USDC, for example 25,000.");
    }
    if (minor <= 0n) fail("INVALID_AMOUNT", "That amount is not valid", "Enter more than zero.");
    const max = BigInt(limits.maxPerLockUsdcMinor);
    if (minor > max) {
      fail(
        "LIMIT_EXCEEDED",
        "Over the per-lock limit",
        `One lock holds at most ${(max / 1_000_000n).toLocaleString("en-US")} USDC. Split it into a schedule of several locks.`,
      );
    }
    let tenor: { tenorSeconds: number } | { maturity: string };
    let maturityMs: number;
    if (typeof input.tenorSeconds === "number") {
      const s = input.tenorSeconds;
      if (!Number.isInteger(s) || s < limits.minTenorSeconds || s > limits.maxTenorSeconds) {
        fail(
          "TENOR_OUT_OF_RANGE",
          "That maturity is out of range",
          `Pick from ${limits.minTenorSeconds / 3600} hour to ${limits.maxTenorSeconds / 86_400} days.`,
        );
      }
      tenor = { tenorSeconds: s };
      maturityMs = Date.now() + s * 1000;
    } else {
      const at = Date.parse(String(input.maturity ?? ""));
      if (!Number.isFinite(at))
        fail("INVALID_REQUEST", "Pick a maturity", "Choose a date and hour.");
      const seconds = Math.floor((at - Date.now()) / 1000);
      if (seconds < limits.minTenorSeconds || seconds > limits.maxTenorSeconds) {
        fail(
          "TENOR_OUT_OF_RANGE",
          "That maturity is out of range",
          `The maturity must be ${limits.minTenorSeconds / 3600} hour to ${limits.maxTenorSeconds / 86_400} days from now.`,
        );
      }
      tenor = { maturity: new Date(at).toISOString() };
      maturityMs = at;
    }
    const choice = input.window ?? "none";
    if (!isWindowChoice(choice)) {
      fail("INVALID_REQUEST", "Pick when you can use the rate", "Choose a window.");
    }
    const w = windowStartFor(choice, Date.now(), maturityMs);
    if (w.error) fail("INVALID_WINDOW", "Check the window", w.error);

    const certa = await signedIn();
    const company = await findCompany(certa, { remember: true });
    if (!company) {
      fail(
        "NO_COMPANY",
        "Set up your company first",
        "Quotes are made for your company.",
        "Open Account to set it up.",
      );
    }
    if (company.kybStatus !== "approved") {
      const e = toUserError(
        new CertaError({
          status: 422,
          code: "KYB_REQUIRED",
          message: `Your company's checks are ${company.kybStatus.replace("_", " ")}.`,
        }),
      );
      fail(e.code, e.title, e.message, e.hint);
    }
    if (!company.managedWallet) {
      fail(
        "NO_MANAGED_WALLET",
        "Your company has no sandbox wallet",
        `Runway Lock signs with the ${productName()}-held sandbox wallet, and this company was created without one.`,
      );
    }
    const q = await certa.quotes.create({
      pair: "USDC/EURC",
      side: input.side,
      usdcNotional: minor.toString(),
      customerId: company.id,
      wallet: company.managedWallet,
      ...tenor,
      ...(w.windowStart ? { windowStart: w.windowStart } : {}),
    });
    return {
      id: q.id,
      side: q.side,
      usdcNotional: q.usdcNotional,
      deliverAmount: q.deliverAmount,
      receiveAmount: q.receiveAmount,
      rate: q.rate,
      fee: q.fee,
      partnerMarkup: q.partnerMarkup,
      deposit: q.deposit,
      maturity: q.maturity,
      windowStart: q.windowStart ?? null,
      expiresAt: q.expiresAt,
      wallet: q.wallet,
      serverNow: new Date().toISOString(),
      counterparty: counterpartyLabel(productName()),
    };
  });
}

/**
 * Accept a quote with Certa signing for the sandbox wallet. The key makes a retry safe.
 * `reference` is the user's label for the lock: trimmed, checked, and left out when empty.
 */
export async function lockQuote(input: {
  quoteId: string;
  idempotencyKey: string;
  reference?: string;
}): Promise<ActionResult<{ id: string; status: string; submitted: string[] }>> {
  return attempt(async () => {
    const quoteId = checkId(input?.quoteId, "quote");
    const idempotencyKey = checkKey(input?.idempotencyKey);
    const ref = checkReference(input?.reference);
    if (!ref.ok) fail("INVALID_REFERENCE", "Check the label", ref.message);
    const certa = await signedIn();
    const lock = await certa.locks.create(
      {
        quoteId,
        execution: "managed",
        ...(ref.reference !== undefined ? { reference: ref.reference } : {}),
      },
      { idempotencyKey },
    );
    return { id: lock.id, status: lock.status, submitted: lock.submitted };
  });
}

// ---------------------------------------------------------------- early exit and sandbox tools

function exitView(
  c: {
    lockId: string;
    cost: string;
    refund: string;
    extraDue?: string;
    expiresAt: string;
    submitted: string[];
  },
  deposit: bigint,
): ExitPrice {
  const cost = BigInt(c.cost);
  return {
    lockId: c.lockId,
    cost: c.cost,
    fromDeposit: (cost < deposit ? cost : deposit).toString(),
    refund: c.refund,
    fromCustomer: c.extraDue ?? "0",
    expiresAt: c.expiresAt,
    serverNow: new Date().toISOString(),
    submitted: c.submitted,
  };
}

/** The signed early-exit price, without doing anything. */
export async function priceEarlyExit(lockId: string): Promise<ActionResult<ExitPrice>> {
  return attempt(async () => {
    const id = checkId(lockId, "lock");
    const certa = await signedIn();
    const lock = await certa.locks.get(id);
    const c = await certa.locks.cancel(id, { previewOnly: true });
    // A window lock cancels what is left: the deposit still held for it.
    return exitView(c, BigInt(lock.window?.remaining.deposit ?? lock.deposit));
  });
}

/**
 * Cancel now, at the previewed cost or less: `maxCost` is the preview's `cost`. If the API's
 * price at this moment is higher it refuses with `PRICE_MOVED` and nothing changes; we then
 * price the exit again so the user can confirm the new cost. Never retried on our own.
 */
export async function confirmEarlyExit(input: {
  lockId: string;
  idempotencyKey: string;
  maxCost: string;
}): Promise<ExitResult> {
  const r = await attempt(async () => {
    const id = checkId(input?.lockId, "lock");
    const idempotencyKey = checkKey(input?.idempotencyKey);
    const maxCost = input?.maxCost;
    if (!isAmount(maxCost)) {
      fail("INVALID_REQUEST", "Invalid request", "The confirmed exit price is not valid.");
    }
    const certa = await signedIn();
    const lock = await certa.locks.get(id);
    const deposit = BigInt(lock.window?.remaining.deposit ?? lock.deposit);
    try {
      const c = await certa.locks.cancel(id, { execution: "managed", maxCost }, { idempotencyKey });
      return { kind: "done" as const, price: exitView(c, deposit) };
    } catch (e) {
      const cost = movedCost(e);
      if (cost === null) throw e;
      let price: ExitPrice | null = null;
      try {
        price = exitView(await certa.locks.cancel(id, { previewOnly: true }), deposit);
      } catch {
        // The user still sees the new cost, and can reprice by hand.
      }
      const error: UserError = {
        ...toUserError(e),
        message: "The exit price went up before you confirmed. Nothing was cancelled or sent.",
      };
      return { kind: "moved" as const, error, moved: { previous: maxCost, cost, price } };
    }
  });
  if (!r.ok) return r;
  return r.data.kind === "done"
    ? { ok: true, data: r.data.price }
    : { ok: false, error: r.data.error, moved: r.data.moved };
}

const ADVANCE_TARGETS = ["maturity", "window_start", "mid_window"] as const;
export type AdvanceTarget = (typeof ADVANCE_TARGETS)[number];

/**
 * Sandbox time travel: the lock's maturity to now, or (window locks) its window open now or
 * now halfway through it. The window keeps its length.
 */
export async function advanceLock(input: {
  lockId: string;
  idempotencyKey: string;
  to?: AdvanceTarget;
}): Promise<ActionResult<{ maturity: string; submitted: string[] }>> {
  return attempt(async () => {
    const id = checkId(input?.lockId, "lock");
    const idempotencyKey = checkKey(input?.idempotencyKey);
    const to = input?.to ?? "maturity";
    if (!ADVANCE_TARGETS.includes(to)) {
      fail("INVALID_REQUEST", "Invalid request", "That time travel target is not valid.");
    }
    const certa = await signedIn();
    const l = await certa.sandbox.advance(id, to, { idempotencyKey });
    return { maturity: l.maturity, submitted: l.submitted };
  });
}

export async function advanceToMaturity(input: {
  lockId: string;
  idempotencyKey: string;
}): Promise<ActionResult<{ maturity: string; submitted: string[] }>> {
  return advanceLock({ ...input, to: "maturity" });
}

/**
 * Use part of a window lock's rate now: Certa sends the drawdown from the sandbox wallet. The
 * amount is checked against what is left before anything is sent; the key makes a retry safe.
 */
export async function drawDown(input: {
  lockId: string;
  idempotencyKey: string;
  amount: string;
}): Promise<ActionResult<DrawdownView>> {
  return attempt(async () => {
    const id = checkId(input?.lockId, "lock");
    const idempotencyKey = checkKey(input?.idempotencyKey);
    const certa = await signedIn();
    const lock = await certa.locks.get(id);
    if (!lock.window) {
      fail("WRONG_STATE", "Not a window lock", "This lock settles at maturity only.");
    }
    const amount = checkDrawdown(String(input?.amount ?? ""), lock.window.remaining.usdcNotional);
    if (!amount.ok) fail("INVALID_AMOUNT", "Check the amount", amount.message);
    const d = await certa.locks.drawdown(
      id,
      { usdcAmount: amount.minor.toString(), execution: "managed" },
      { idempotencyKey },
    );
    return {
      usdcAmount: d.usdcAmount,
      deliverAmount: d.deliverAmount,
      receiveAmount: d.receiveAmount,
      depositReleased: d.depositReleased,
      remaining: d.remaining,
      submitted: d.submitted,
    };
  });
}

export async function settleNow(input: {
  lockId: string;
  idempotencyKey: string;
}): Promise<ActionResult<{ status: string; submitted: string[] }>> {
  return attempt(async () => {
    const id = checkId(input?.lockId, "lock");
    const idempotencyKey = checkKey(input?.idempotencyKey);
    const certa = await signedIn();
    const l = await certa.locks.settle(id, { execution: "managed" }, { idempotencyKey });
    return { status: l.status, submitted: l.submitted };
  });
}
