/**
 * <weaveos-lock-button>: shows a guaranteed rate for one payment and locks it on a click.
 *
 *   <weaveos-lock-button
 *     api-url="https://sandbox-api.weaveos.xyz" token="ct_test_…" customer-id="…"
 *     pair="USDC/EURC" side="sell_base" amount="10000000" tenor="604800"
 *     theme="auto" terms-url="https://…" counterparty="WeaveOS">
 *   </weaveos-lock-button>
 *
 * The token is a customer token from your server (POST /v1/customer-tokens), never an API key.
 * Events: `weaveos-locked` (detail: { lockId, lock }), `weaveos-error` (detail: { code, message }).
 * Properties: `onLocked(lock)`, and for `execution="unsigned"`, `onTransactions(txs)`, which
 * signs and sends the transactions with your wallet and resolves when they are sent.
 *
 * Theming: CSS custom properties on the element (--weaveos-accent, --weaveos-bg, --weaveos-fg,
 * --weaveos-muted, --weaveos-border, --weaveos-radius, --weaveos-font), and theme="light|dark|auto".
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
  --weaveos-accent: #1f5eff;
  --weaveos-accent-fg: #ffffff;
  --weaveos-bg: #ffffff;
  --weaveos-fg: #14161a;
  --weaveos-muted: #5b6270;
  --weaveos-border: #d8dce3;
  --weaveos-radius: 12px;
  --weaveos-font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  display: block;
  max-width: 420px;
  font-family: var(--weaveos-font);
  color: var(--weaveos-fg);
}
:host([theme="dark"]) {
  --weaveos-accent: #6b95ff;
  --weaveos-accent-fg: #0b0d12;
  --weaveos-bg: #15181f;
  --weaveos-fg: #eef0f4;
  --weaveos-muted: #a3aab8;
  --weaveos-border: #2c313c;
}
@media (prefers-color-scheme: dark) {
  :host([theme="auto"]) {
    --weaveos-accent: #6b95ff;
    --weaveos-accent-fg: #0b0d12;
    --weaveos-bg: #15181f;
    --weaveos-fg: #eef0f4;
    --weaveos-muted: #a3aab8;
    --weaveos-border: #2c313c;
  }
}
.card {
  background: var(--weaveos-bg);
  border: 1px solid var(--weaveos-border);
  border-radius: var(--weaveos-radius);
  padding: 16px;
}
.headline { margin: 0 0 4px; font-size: 0.875rem; color: var(--weaveos-muted); font-weight: 500; }
.amount { margin: 0 0 12px; font-size: 1.5rem; font-weight: 650; font-variant-numeric: tabular-nums; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0 0 16px; font-size: 0.875rem; }
dt { color: var(--weaveos-muted); }
dd { margin: 0; text-align: end; font-variant-numeric: tabular-nums; }
button {
  width: 100%;
  min-height: 44px;
  border: 0;
  border-radius: calc(var(--weaveos-radius) - 4px);
  background: var(--weaveos-accent);
  color: var(--weaveos-accent-fg);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
[hidden] { display: none !important; }
button[aria-disabled="true"] { opacity: 0.6; cursor: not-allowed; }
button:focus-visible, a:focus-visible, .headline:focus-visible { outline: 3px solid var(--weaveos-accent); outline-offset: 2px; }
.fine { margin: 12px 0 0; font-size: 0.75rem; color: var(--weaveos-muted); }
a { color: inherit; }
.error { color: #b3261e; }
:host([theme="dark"]) .error { color: #ff8a80; }
@media (prefers-color-scheme: dark) { :host([theme="auto"]) .error { color: #ff8a80; } }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (prefers-reduced-motion: no-preference) { button { transition: filter 120ms ease-out; } button:hover:not([aria-disabled="true"]) { filter: brightness(1.08); } }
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

/**
 * Built once per element; #render only changes text, attributes and `hidden`. The headline takes
 * the focus (tabindex -1) when the control that had it goes away, as when the lock completes.
 */
const TEMPLATE = `<style>${STYLE}</style>
<section class="card" aria-label="Guaranteed rate">
  <p class="headline" id="h" tabindex="-1" data-part="headline"></p>
  <p class="amount" aria-describedby="h" data-part="amount" hidden></p>
  <dl data-part="details" hidden>
    <dt>You deliver</dt><dd data-part="deliver"></dd>
    <dt>Rate</dt><dd data-part="rate"></dd>
    <dt>Fee</dt><dd data-part="fee"></dd>
    <dt>Deposit</dt><dd data-part="deposit"></dd>
    <dt>Settles</dt><dd data-part="settles"></dd>
  </dl>
  <p class="fine" data-part="lock-info" hidden></p>
  <p class="error" role="alert" data-part="error" hidden></p>
  <button type="button" data-part="action" hidden>Lock rate</button>
  <p class="fine" data-part="fine">Locked with <span data-part="counterparty"></span><span data-part="terms" hidden>. <a data-part="terms-link" target="_blank" rel="noopener">Terms</a></span>.</p>
  <p class="sr" role="status" aria-live="polite" data-part="status"></p>
</section>`;

interface Ui {
  headline: HTMLElement;
  amount: HTMLElement;
  details: HTMLElement;
  deliver: HTMLElement;
  rate: HTMLElement;
  fee: HTMLElement;
  deposit: HTMLElement;
  settles: HTMLElement;
  lockInfo: HTMLElement;
  error: HTMLElement;
  action: HTMLButtonElement;
  fine: HTMLElement;
  counterparty: HTMLElement;
  terms: HTMLElement;
  termsLink: HTMLAnchorElement;
  status: HTMLElement;
}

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

export class WeaveOSLockButton extends HTMLElement {
  static observedAttributes = [...ATTRS];

  /** Called with the lock once it is created (also the `weaveos-locked` event). */
  onLocked: ((lock: WidgetLock) => void) | null = null;
  /** For execution="unsigned": sign and send these with your wallet; resolve when sent. */
  onTransactions: ((txs: WidgetTransaction[]) => Promise<void>) | null = null;

  #state: State = { kind: "idle" };
  #root: ShadowRoot;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #refreshQueued = false;
  #ui: Ui;
  #view: "loading" | "quote" | "locked" | "error" = "loading";

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: "open" });
    this.#root.innerHTML = TEMPLATE;
    const part = <T extends HTMLElement = HTMLElement>(name: string) =>
      this.#root.querySelector<T>(`[data-part="${name}"]`)!;
    this.#ui = {
      headline: part("headline"),
      amount: part("amount"),
      details: part("details"),
      deliver: part("deliver"),
      rate: part("rate"),
      fee: part("fee"),
      deposit: part("deposit"),
      settles: part("settles"),
      lockInfo: part("lock-info"),
      error: part("error"),
      action: part<HTMLButtonElement>("action"),
      fine: part("fine"),
      counterparty: part("counterparty"),
      terms: part("terms"),
      termsLink: part<HTMLAnchorElement>("terms-link"),
      status: part("status"),
    };
    this.#ui.action.addEventListener("click", () =>
      this.#state.kind === "error" ? void this.#quote() : void this.#lock(),
    );
    this.#render();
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
        new CustomEvent("weaveos-locked", {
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
      new CustomEvent("weaveos-error", {
        detail: { code, message },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #set(s: State) {
    this.#state = s;
    this.#render();
  }

  /**
   * Shows the state by updating the nodes built once in the constructor (text, attributes,
   * `hidden`), never by replacing them, so keyboard focus and the live region survive every
   * re-quote. Busy states use aria-disabled, not `disabled`, which would drop the focus.
   */
  #render() {
    const ui = this.#ui;
    const s = this.#state;
    const focused = this.#root.activeElement;
    const locale = this.#attr("locale") || undefined;
    const terms = this.#attr("terms-url");
    setText(ui.counterparty, this.#attr("counterparty") || "WeaveOS");
    show(ui.terms, Boolean(terms));
    if (terms && ui.termsLink.getAttribute("href") !== terms)
      ui.termsLink.setAttribute("href", terms);

    // While a new quote loads, the last quote (or error) stays on show with its button inert.
    const refreshing = s.kind === "loading";
    const view =
      s.kind === "ready" || s.kind === "locking"
        ? "quote"
        : s.kind === "locked" || s.kind === "error"
          ? s.kind
          : this.#view === "quote" || this.#view === "error"
            ? this.#view
            : "loading";
    this.#view = view;
    const date = (iso: string) =>
      new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });

    if (s.kind === "ready" || s.kind === "locking") {
      const q = s.quote;
      const get = q.side === "sell_base" ? "EURC" : "USDC";
      const give = q.side === "sell_base" ? "USDC" : "EURC";
      const amount = `${formatMinor(q.receiveAmount, locale)} ${get}`;
      setText(ui.headline, "Guaranteed amount");
      setText(ui.amount, amount);
      setText(ui.deliver, `${formatMinor(q.deliverAmount, locale)} ${give}`);
      setText(ui.rate, `${shortRate(q.rate)} EURC per USDC`);
      setText(
        ui.fee,
        `${formatMinor((BigInt(q.fee) + BigInt(q.partnerMarkup)).toString(), locale)} USDC`,
      );
      setText(ui.deposit, `${formatMinor(q.deposit, locale)} USDC`);
      setText(ui.settles, date(q.maturity));
      setText(
        ui.status,
        s.kind === "locking" ? "Locking the rate." : `Guaranteed amount ${amount}.`,
      );
    } else if (s.kind === "locked") {
      const get = (this.#attr("side") || "sell_base") === "sell_base" ? "EURC" : "USDC";
      setText(ui.headline, "Rate locked");
      setText(ui.amount, `${formatMinor(s.lock.receiveAmount, locale)} ${get}`);
      setText(ui.lockInfo, `Lock ${s.lock.id}. Settles ${date(s.lock.maturity)}.`);
      setText(ui.status, "Rate locked.");
    } else if (s.kind === "error") {
      setText(ui.status, "");
    } else if (view === "loading") {
      setText(ui.headline, "Getting a guaranteed rate…");
      setText(ui.status, "Getting a guaranteed rate.");
    }
    // The alert is emptied when hidden, so the next error is a change a screen reader announces.
    setText(
      ui.error,
      s.kind === "error" ? s.message : view === "error" ? ui.error.textContent! : "",
    );

    show(ui.headline, view !== "error");
    show(ui.amount, view === "quote" || view === "locked");
    show(ui.details, view === "quote");
    show(ui.lockInfo, view === "locked");
    show(ui.error, view === "error");
    show(ui.fine, view !== "locked");
    show(ui.action, view === "quote" || view === "error");
    setText(
      ui.action,
      view === "error" ? "Try again" : s.kind === "locking" ? "Locking…" : "Lock rate",
    );
    setAttr(ui.action, "aria-disabled", refreshing || s.kind === "locking" ? "true" : null);
    setAttr(ui.action, "aria-busy", s.kind === "locking" ? "true" : null);

    // A control that had the focus and is now hidden hands it to the nearest equivalent.
    if (focused instanceof HTMLElement && focused.closest("[hidden]")) {
      (ui.action.hidden ? ui.headline : ui.action).focus();
    }
  }
}

function setText(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

function setAttr(node: Element, name: string, value: string | null) {
  if (value === null) node.removeAttribute(name);
  else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

function show(node: HTMLElement, on: boolean) {
  if (node.hidden === on) node.hidden = !on;
}

/** Register <weaveos-lock-button> once (safe to call more than once). */
export function defineLockButton(name = "weaveos-lock-button") {
  if (typeof customElements !== "undefined" && !customElements.get(name)) {
    customElements.define(name, WeaveOSLockButton);
  }
}
