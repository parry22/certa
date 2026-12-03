/**
 * <certa-lock-button>: shows a guaranteed rate for one payment and locks it on a click.
 *
 *   <certa-lock-button
 *     api-url="https://sandbox.example.com" token="ct_test_…" customer-id="…"
 *     pair="USDC/EURC" side="sell_base" amount="10000000" tenor="604800"
 *     theme="auto" terms-url="https://…" counterparty="Certa (testnet)">
 *   </certa-lock-button>
 *
 * The token is a customer token from your server (POST /v1/customer-tokens), never an API key.
 * Events: `certa-locked` (detail: { lockId, lock }), `certa-error` (detail: { code, message }).
 * Properties: `onLocked(lock)`, and for `execution="unsigned"`, `onTransactions(txs)`, which
 * signs and sends the transactions with your wallet and resolves when they are sent.
 *
 * Theming: CSS custom properties on the element (--certa-accent, --certa-bg, --certa-fg,
 * --certa-muted, --certa-border, --certa-radius, --certa-font), and theme="light|dark|auto".
 */

export interface WidgetTransaction {
  chainId: number;
  to: string;
  data: string;
  value: string;
  description: string;
}

export interface WidgetLock {
  id: string;
  status: string;
  maturity: string;
  receiveAmount: string;
  deliverAmount: string;
  rate: string;
  fee: string;
  transactions: WidgetTransaction[];
  submitted: string[];
}

interface WidgetQuote {
  id: string;
  rate: string;
  deliverAmount: string;
  receiveAmount: string;
  fee: string;
  partnerMarkup: string;
  deposit: string;
  maturity: string;
  expiresAt: string;
  side: "sell_base" | "buy_base";
}

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; quote: WidgetQuote }
  | { kind: "locking"; quote: WidgetQuote }
  | { kind: "locked"; lock: WidgetLock }
  | { kind: "error"; message: string };

const ATTRS = [
  "api-url",
  "token",
  "customer-id",
  "pair",
  "side",
  "amount",
  "tenor",
  "execution",
  "theme",
  "terms-url",
  "counterparty",
  "locale",
] as const;

const STYLE = `
:host {
  --certa-accent: #1f5eff;
  --certa-accent-fg: #ffffff;
  --certa-bg: #ffffff;
  --certa-fg: #14161a;
  --certa-muted: #5b6270;
  --certa-border: #d8dce3;
  --certa-radius: 12px;
  --certa-font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  display: block;
  max-width: 420px;
  font-family: var(--certa-font);
  color: var(--certa-fg);
}
:host([theme="dark"]) {
  --certa-accent: #6b95ff;
  --certa-accent-fg: #0b0d12;
  --certa-bg: #15181f;
  --certa-fg: #eef0f4;
  --certa-muted: #a3aab8;
  --certa-border: #2c313c;
}
@media (prefers-color-scheme: dark) {
  :host([theme="auto"]) {
    --certa-accent: #6b95ff;
    --certa-accent-fg: #0b0d12;
    --certa-bg: #15181f;
    --certa-fg: #eef0f4;
    --certa-muted: #a3aab8;
    --certa-border: #2c313c;
  }
}
.card {
  background: var(--certa-bg);
  border: 1px solid var(--certa-border);
  border-radius: var(--certa-radius);
  padding: 16px;
}
.headline { margin: 0 0 4px; font-size: 0.875rem; color: var(--certa-muted); font-weight: 500; }
.amount { margin: 0 0 12px; font-size: 1.5rem; font-weight: 650; font-variant-numeric: tabular-nums; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0 0 16px; font-size: 0.875rem; }
dt { color: var(--certa-muted); }
dd { margin: 0; text-align: end; font-variant-numeric: tabular-nums; }
button {
  width: 100%;
  min-height: 44px;
  border: 0;
  border-radius: calc(var(--certa-radius) - 4px);
  background: var(--certa-accent);
  color: var(--certa-accent-fg);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
button:disabled { opacity: 0.6; cursor: not-allowed; }
button:focus-visible, a:focus-visible { outline: 3px solid var(--certa-accent); outline-offset: 2px; }
.fine { margin: 12px 0 0; font-size: 0.75rem; color: var(--certa-muted); }
a { color: inherit; }
.error { color: #b3261e; }
:host([theme="dark"]) .error { color: #ff8a80; }
@media (prefers-color-scheme: dark) { :host([theme="auto"]) .error { color: #ff8a80; } }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (prefers-reduced-motion: no-preference) { button { transition: filter 120ms ease-out; } button:hover:not(:disabled) { filter: brightness(1.08); } }
`;

/** Minor units (6 decimals) as a localised amount: "9,180.00". */
export function formatMinor(minor: string, locale?: string): string {
  const n = BigInt(minor);
  const whole = n / 1_000_000n;
  const cents = (n % 1_000_000n) / 10_000n; // 2 places, rounded down
  const sep = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === "decimal");
  return `${new Intl.NumberFormat(locale).format(whole)}${sep?.value ?? "."}${cents.toString().padStart(2, "0")}`;
}

/** A decimal rate string cut to 4 places for display ("0.91657…" → "0.9165"); amounts stay exact. */
export function shortRate(rate: string): string {
  const [whole, frac = ""] = rate.split(".");
  return frac ? `${whole}.${frac.slice(0, 4).padEnd(4, "0")}` : rate;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * A v4 UUID for Idempotency-Key. crypto.randomUUID exists only in secure contexts (HTTPS,
 * localhost), so plain-HTTP host pages fall back to crypto.getRandomValues, which is everywhere.
 */
function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export class CertaLockButton extends HTMLElement {
  static observedAttributes = [...ATTRS];

  /** Called with the lock once it is created (also the `certa-locked` event). */
  onLocked: ((lock: WidgetLock) => void) | null = null;
  /** For execution="unsigned": sign and send these with your wallet; resolve when sent. */
  onTransactions: ((txs: WidgetTransaction[]) => Promise<void>) | null = null;

  #state: State = { kind: "idle" };
  #root: ShadowRoot;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #refreshQueued = false;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    if (!this.hasAttribute("theme")) this.setAttribute("theme", "auto");
    this.#queueRefresh();
  }

  disconnectedCallback() {
    clearTimeout(this.#timer);
  }

  attributeChangedCallback() {
    if (this.isConnected) this.#queueRefresh();
  }

  /** Get a fresh quote now. */
  refresh(): Promise<void> {
    return this.#quote();
  }

  #attr(name: (typeof ATTRS)[number]) {
    return this.getAttribute(name) ?? "";
  }

  #queueRefresh() {
    if (this.#refreshQueued) return;
    this.#refreshQueued = true;
    queueMicrotask(() => {
      this.#refreshQueued = false;
      void this.#quote();
    });
  }

  async #api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.#attr("api-url").replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.#attr("token")}`,
        ...(method === "POST"
          ? { "content-type": "application/json", "idempotency-key": uuid() }
          : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const err = new Error(String(json.message ?? `HTTP ${res.status}`));
      (err as Error & { code?: string }).code = String(json.code ?? "HTTP_ERROR");
      throw err;
    }
    return json as T;
  }

  async #quote() {
    if (this.#state.kind === "locking" || this.#state.kind === "locked") return;
    for (const a of ["api-url", "token", "customer-id", "amount"] as const) {
      if (!this.#attr(a)) {
        this.#set({ kind: "error", message: `Set the ${a} attribute.` });
        return;
      }
    }
    clearTimeout(this.#timer);
    this.#set({ kind: "loading" });
    try {
      const quote = await this.#api<WidgetQuote>("POST", "/v1/quotes", {
        pair: this.#attr("pair") || "USDC/EURC",
        side: this.#attr("side") || "sell_base",
        usdcNotional: this.#attr("amount"),
        tenorSeconds: Number(this.#attr("tenor") || 7 * 86_400),
        customerId: this.#attr("customer-id"),
      });
      this.#set({ kind: "ready", quote });
      // A quote is firm for 30 seconds: fetch a new one just before it runs out.
      const ms = Math.max(1_000, Date.parse(quote.expiresAt) - Date.now() - 2_000);
      this.#timer = setTimeout(() => void this.#quote(), ms);
    } catch (e) {
      this.#fail(e);
    }
  }

  async #lock() {
    if (this.#state.kind !== "ready") return;
    const quote = this.#state.quote;
    clearTimeout(this.#timer);
    this.#set({ kind: "locking", quote });
    const execution = this.#attr("execution") || "managed";
    try {
      const lock = await this.#api<WidgetLock>("POST", "/v1/locks", {
        quoteId: quote.id,
        execution,
      });
      if (execution === "unsigned") {
        if (!this.onTransactions) {
          throw Object.assign(new Error("Set onTransactions to sign with your wallet."), {
            code: "NO_SIGNER",
          });
        }
        await this.onTransactions(lock.transactions);
      }
      this.#set({ kind: "locked", lock });
      this.onLocked?.(lock);
      this.dispatchEvent(
        new CustomEvent("certa-locked", {
          detail: { lockId: lock.id, lock },
          bubbles: true,
          composed: true,
        }),
      );
    } catch (e) {
      this.#fail(e);
    }
  }

  #fail(e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    const code = (e as { code?: string } | null)?.code ?? "ERROR";
    this.#set({ kind: "error", message });
    this.dispatchEvent(
      new CustomEvent("certa-error", { detail: { code, message }, bubbles: true, composed: true }),
    );
  }

  #set(s: State) {
    this.#state = s;
    this.#render();
  }

  #render() {
    const s = this.#state;
    const locale = this.#attr("locale") || undefined;
    const counterparty = esc(this.#attr("counterparty") || "Certa");
    const terms = this.#attr("terms-url");
    const fine = `<p class="fine">Locked with ${counterparty}${
      terms ? `. <a href="${esc(terms)}" target="_blank" rel="noopener">Terms</a>` : ""
    }.</p>`;
    let body: string;
    let status = "";
    if (s.kind === "ready" || s.kind === "locking") {
      const q = s.quote;
      const get = q.side === "sell_base" ? "EURC" : "USDC";
      const give = q.side === "sell_base" ? "USDC" : "EURC";
      const date = new Date(q.maturity).toLocaleString(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      });
      const busy = s.kind === "locking";
      body = `
        <p class="headline" id="h">Guaranteed amount</p>
        <p class="amount" aria-describedby="h">${formatMinor(q.receiveAmount, locale)} ${get}</p>
        <dl>
          <dt>You deliver</dt><dd>${formatMinor(q.deliverAmount, locale)} ${give}</dd>
          <dt>Rate</dt><dd>${esc(shortRate(q.rate))} EURC per USDC</dd>
          <dt>Fee</dt><dd>${formatMinor((BigInt(q.fee) + BigInt(q.partnerMarkup)).toString(), locale)} USDC</dd>
          <dt>Deposit</dt><dd>${formatMinor(q.deposit, locale)} USDC</dd>
          <dt>Settles</dt><dd>${esc(date)}</dd>
        </dl>
        <button type="button" ${busy ? 'disabled aria-busy="true"' : ""}>${busy ? "Locking…" : "Lock rate"}</button>
        ${fine}`;
      status = busy ? "Locking the rate." : "";
    } else if (s.kind === "locked") {
      body = `
        <p class="headline">Rate locked</p>
        <p class="amount">${formatMinor(s.lock.receiveAmount, locale)} ${(this.#attr("side") || "sell_base") === "sell_base" ? "EURC" : "USDC"}</p>
        <p class="fine">Lock ${esc(s.lock.id)}. Settles ${esc(new Date(s.lock.maturity).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }))}.</p>`;
      status = "Rate locked.";
    } else if (s.kind === "error") {
      body = `<p class="error" role="alert">${esc(s.message)}</p>
        <button type="button" data-retry>Try again</button>${fine}`;
    } else {
      body = `<p class="headline">Getting a guaranteed rate…</p>${fine}`;
      status = "Getting a guaranteed rate.";
    }
    this.#root.innerHTML = `<style>${STYLE}</style>
      <section class="card" aria-label="Guaranteed rate">${body}
        <p class="sr" role="status" aria-live="polite">${status}</p>
      </section>`;
    const button = this.#root.querySelector("button");
    button?.addEventListener("click", () =>
      button.hasAttribute("data-retry") ? void this.#quote() : void this.#lock(),
    );
  }
}

/** Register <certa-lock-button> once (safe to call more than once). */
export function defineLockButton(name = "certa-lock-button") {
  if (typeof customElements !== "undefined" && !customElements.get(name)) {
    customElements.define(name, CertaLockButton);
  }
}
