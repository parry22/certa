"use client";

import { useActionState, useRef, useState } from "react";
import { requestInterest } from "../app/demo/actions";
import type { InterestState } from "../lib/interest";
import { LINKS, type InterestKind } from "../lib/links";

const PRODUCTS = [
  "Treasury Hedging",
  "Weekend Liquidity",
  "Partner API",
  "Liquidity Pool",
] as const;
type Product = (typeof PRODUCTS)[number];

/** The use case preselected when a call to action links here with `?kind=`. */
const PRODUCT_FOR_KIND: Record<InterestKind, Product> = {
  demo: "Treasury Hedging",
  runway: "Treasury Hedging",
  partners: "Partner API",
  pool: "Liquidity Pool",
};

const INITIAL: InterestState = { status: "idle" };

/** A random key; crypto.randomUUID needs a secure context, getRandomValues does not. */
function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === "function" && window.isSecureContext) {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function DemoForm({ kind = "demo" }: { kind?: InterestKind }) {
  const [state, action, pending] = useActionState(requestInterest, INITIAL);
  const [product, setProduct] = useState<Product>(PRODUCT_FOR_KIND[kind]);
  // Controlled, so a failed send keeps what the visitor typed (React resets forms after actions).
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [volume, setVolume] = useState("$1M – $10M / mo");
  const sent = state.status === "sent";
  // One Idempotency-Key per submission: a retry of the same details reuses it, so the API
  // never records the request twice; changed details make a new submission with a new key.
  const submission = useRef<{ details: string; key: string } | null>(null);

  function submit(form: FormData) {
    const details = JSON.stringify([kind, email, company, product, volume]);
    if (submission.current?.details !== details) {
      submission.current = { details, key: newIdempotencyKey() };
    }
    form.set("idempotencyKey", submission.current.key);
    action(form);
  }

  return (
    <form action={submit} className="fyn-card rounded-2xl p-7 sm:p-9" aria-label="Book a demo">
      <h2 className="text-xl font-medium text-white">Request institutional onboarding</h2>
      <p className="mt-1.5 text-[14px] text-[#8c8c8c]" role="status" aria-live="polite">
        {sent
          ? "Request received—our desk will reply within one business day."
          : "Share your currency flows and target volume to receive dashboard and API access."}
      </p>
      {state.status === "error" ? (
        <p
          className="mt-4 rounded-lg border border-white/[0.16] bg-[#1b1b1b] px-4 py-3 text-[14px] text-white"
          role="alert"
        >
          {state.message}
        </p>
      ) : null}

      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="product" value={product} />
      <input type="hidden" name="source" value={`web:/demo?kind=${kind}`} />

      <fieldset disabled={sent || pending} className="mt-6 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="d-email"
              className="font-mono-ui block text-[11px] tracking-[0.12em] text-[#808080] uppercase"
            >
              Work email
            </label>
            <input
              id="d-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="treasury@company.com"
              className="mt-1.5 h-11 w-full rounded-lg border border-white/[0.12] bg-[#0a0a0a] px-3.5 text-[14px] text-white outline-none focus:border-white/40"
            />
          </div>
          <div>
            <label
              htmlFor="d-company"
              className="font-mono-ui block text-[11px] tracking-[0.12em] text-[#808080] uppercase"
            >
              Company
            </label>
            <input
              id="d-company"
              name="company"
              type="text"
              required
              autoComplete="organization"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="Northwind Labs"
              className="mt-1.5 h-11 w-full rounded-lg border border-white/[0.12] bg-[#0a0a0a] px-3.5 text-[14px] text-white outline-none focus:border-white/40"
            />
          </div>
        </div>

        <div role="group" aria-labelledby="d-product-label">
          <span
            id="d-product-label"
            className="font-mono-ui block text-[11px] tracking-[0.12em] text-[#808080] uppercase"
          >
            Primary use case
          </span>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {PRODUCTS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={product === p}
                onClick={() => setProduct(p)}
                className={`h-10 rounded-lg border text-[13px] font-medium transition ${
                  product === p
                    ? "border-white bg-white text-[#0a0a0a]"
                    : "border-white/[0.1] bg-[#0a0a0a] text-[#8c8c8c] hover:text-white"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label
            htmlFor="d-volume"
            className="font-mono-ui block text-[11px] tracking-[0.12em] text-[#808080] uppercase"
          >
            Estimated monthly volume
          </label>
          <select
            id="d-volume"
            name="volume"
            value={volume}
            onChange={(e) => setVolume(e.target.value)}
            className="mt-1.5 h-11 w-full rounded-lg border border-white/[0.12] bg-[#0a0a0a] px-3.5 text-[14px] text-white outline-none focus:border-white/40"
          >
            <option value="$100k – $1M / mo">$100k – $1M / month</option>
            <option value="$1M – $10M / mo">$1M – $10M / month</option>
            <option value="$10M+ / mo">$10M+ / month</option>
          </select>
        </div>

        <button type="submit" className="fyn-pill-light h-11 w-full justify-center">
          <span>{pending ? "Sending…" : "Book a demo"}</span>
          <span aria-hidden="true">›</span>
        </button>
      </fieldset>

      {LINKS.booking ? (
        <p className="mt-5 text-center text-[14px] text-[#8c8c8c]">
          <a
            href={LINKS.booking}
            target="_blank"
            rel="noreferrer"
            className="fyn-link-underline justify-center"
          >
            <span>Pick a time</span>
            <span className="fyn-arrow" aria-hidden="true">
              ↗
            </span>
          </a>
        </p>
      ) : null}
    </form>
  );
}
