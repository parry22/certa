"use client";

import { useState, type FormEvent } from "react";
import { LINKS } from "../lib/links";

const PRODUCTS = ["Treasury Hedging", "Weekend Liquidity", "Partner API", "Liquidity Pool"] as const;

export function DemoForm() {
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [product, setProduct] = useState<(typeof PRODUCTS)[number]>("Treasury Hedging");
  const [volume, setVolume] = useState("$1M – $10M / mo");
  const [sent, setSent] = useState(false);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!e.currentTarget.reportValidity()) return;
    const body = encodeURIComponent(
      `Work email: ${email}\nCompany: ${company}\nProduct: ${product}\nMonthly volume: ${volume}\nPairs: USDC / EURC\n`,
    );
    window.location.href = `mailto:${LINKS.accessEmail}?subject=${encodeURIComponent(
      `Certa Onboarding — ${product}`,
    )}&body=${body}`;
    setSent(true);
  }

  return (
    <form
      onSubmit={submit}
      className="fyn-card rounded-2xl p-7 sm:p-9"
      aria-label="Book a demo"
    >
      <h2 className="text-xl font-medium text-white">Request institutional onboarding</h2>
      <p className="mt-1.5 text-[14px] text-[#8c8c8c]">
        {sent
          ? "Your email draft is ready—send it and our desk will reply within one business day."
          : "Share your currency flows and target volume to receive dashboard and API access."}
      </p>

      <div className="mt-6 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="d-email"
              className="font-mono-ui block text-[11px] tracking-[0.12em] text-[#737373] uppercase"
            >
              Work email
            </label>
            <input
              id="d-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="treasury@company.com"
              className="mt-1.5 h-11 w-full rounded-lg border border-white/[0.12] bg-[#0a0a0a] px-3.5 text-[14px] text-white outline-none focus:border-white/40"
            />
          </div>
          <div>
            <label
              htmlFor="d-company"
              className="font-mono-ui block text-[11px] tracking-[0.12em] text-[#737373] uppercase"
            >
              Company
            </label>
            <input
              id="d-company"
              type="text"
              required
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="Northwind Labs"
              className="mt-1.5 h-11 w-full rounded-lg border border-white/[0.12] bg-[#0a0a0a] px-3.5 text-[14px] text-white outline-none focus:border-white/40"
            />
          </div>
        </div>

        <div>
          <span className="font-mono-ui block text-[11px] tracking-[0.12em] text-[#737373] uppercase">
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
            className="font-mono-ui block text-[11px] tracking-[0.12em] text-[#737373] uppercase"
          >
            Estimated monthly volume
          </label>
          <select
            id="d-volume"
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
          <span>Book a demo</span>
          <span aria-hidden="true">›</span>
        </button>
      </div>
    </form>
  );
}
