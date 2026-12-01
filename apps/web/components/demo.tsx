"use client";

import { useState, type FormEvent } from "react";

const CHOICES = ["Hedging", "Platform API"] as const;

/** The page ends with the product's first dialog already open: book a demo. */
export function Demo({ inbox, runway }: { inbox: string; runway: string }) {
  const [email, setEmail] = useState("treasury@yourcompany.com");
  const [choice, setChoice] = useState<(typeof CHOICES)[number]>("Hedging");
  const [sent, setSent] = useState(false);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!e.currentTarget.reportValidity()) return;
    const body = encodeURIComponent(
      `Work email: ${email}\nInterested in: ${choice}\n\nMonthly volume:\nPairs:\n`,
    );
    window.location.href = `mailto:${inbox}?subject=${encodeURIComponent("Demo request")}&body=${body}`;
    setSent(true);
  }
  return (
    <section id="demo" className="demo" aria-labelledby="demo-title">
      <div className="demo__copy">
        <h2 id="demo-title" className="demo__title">
          Lock your first rate
        </h2>
        <p>
          {sent
            ? "Your email app has the request ready. Send it and we reply within a day."
            : "Thirty minutes: your flows, the pairs you need, a live testnet quote. "}
          {!sent ? (
            <a className="demo__link" href={runway}>
              Or try testnet now →
            </a>
          ) : null}
        </p>
      </div>
      <form className="dialog" data-ui onSubmit={submit} aria-label="Book a demo">
        <strong className="dialog__title">Book a demo</strong>
        <label htmlFor="demo-email">Work email</label>
        <input
          id="demo-email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <span className="dialog__label" id="demo-choice">
          Interested in
        </span>
        <div className="dialog__seg" role="group" aria-labelledby="demo-choice">
          {CHOICES.map((c) => (
            <button key={c} type="button" aria-pressed={choice === c} onClick={() => setChoice(c)}>
              {c}
            </button>
          ))}
        </div>
        <button type="submit" className="dialog__go">
          Book a demo
        </button>
      </form>
    </section>
  );
}
