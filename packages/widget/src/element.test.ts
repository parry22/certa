// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CertaLockButton, defineLockButton, formatMinor, shortRate } from "./element.js";

const quote = {
  id: "q1",
  rate: "0.918",
  deliverAmount: "10000000",
  receiveAmount: "9180000",
  fee: "20000",
  partnerMarkup: "0",
  deposit: "500000",
  maturity: "2026-12-10T12:00:00.000Z",
  expiresAt: new Date(Date.now() + 30_000).toISOString(),
  side: "sell_base",
};
const lock = {
  id: "l1",
  status: "pending",
  maturity: quote.maturity,
  receiveAmount: "9180000",
  deliverAmount: "10000000",
  rate: "0.918",
  fee: "20000",
  transactions: [{ chainId: 5042002, to: "0xabc", data: "0x", value: "0", description: "Approve" }],
  submitted: [],
};

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

function mount(attrs: Record<string, string> = {}) {
  const el = document.createElement("certa-lock-button") as CertaLockButton;
  const all = {
    "api-url": "https://api.test/",
    token: "ct_test_abc",
    "customer-id": "c1",
    amount: "10000000",
    ...attrs,
  };
  for (const [k, v] of Object.entries(all)) el.setAttribute(k, v);
  document.body.append(el);
  return el;
}

const text = (el: CertaLockButton) => el.shadowRoot!.textContent!.replace(/\s+/g, " ");

describe("formatMinor", () => {
  it("shows two decimals, rounded down, without floats", () => {
    expect(formatMinor("9180000", "en-US")).toBe("9.18");
    expect(formatMinor("1234567899999", "en-US")).toBe("1,234,567.89");
    expect(formatMinor("1234567899999", "de-DE")).toBe("1.234.567,89");
    expect(formatMinor("5", "en-US")).toBe("0.00");
  });
});

describe("shortRate", () => {
  it("cuts the rate to 4 places for display", () => {
    expect(shortRate("0.916570762653825718")).toBe("0.9165");
    expect(shortRate("1.2")).toBe("1.2000");
    expect(shortRate("1")).toBe("1");
  });
});

describe("<certa-lock-button>", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    defineLockButton();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("asks for the missing attribute instead of calling the API", async () => {
    const el = mount({ token: "" });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text(el)).toContain("Set the token attribute.");
  });

  it("quotes with the customer token and shows the guaranteed amount", async () => {
    fetchMock.mockResolvedValueOnce(respond(201, quote));
    const el = mount({
      tenor: "3600",
      counterparty: "WeaveOS (testnet)",
      "terms-url": "https://t.test",
    });
    await settle();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.test/v1/quotes");
    expect(init.headers.authorization).toBe("Bearer ct_test_abc");
    expect(init.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(init.body)).toEqual({
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "10000000",
      tenorSeconds: 3600,
      customerId: "c1",
    });
    const t = text(el);
    expect(t).toContain("9.18 EURC");
    expect(t).toContain("0.9180 EURC per USDC");
    expect(t).toContain("10.00 USDC");
    expect(t).toContain("Locked with WeaveOS (testnet)");
    expect(el.shadowRoot!.querySelector("a")!.getAttribute("href")).toBe("https://t.test");
    expect(el.shadowRoot!.querySelector("button")!.textContent).toBe("Lock rate");
  });

  it("locks on a click and reports the lock", async () => {
    fetchMock.mockResolvedValueOnce(respond(201, quote)).mockResolvedValueOnce(respond(201, lock));
    const el = mount();
    const onLocked = vi.fn();
    el.onLocked = onLocked;
    const events: CustomEvent[] = [];
    document.addEventListener("certa-locked", (e) => events.push(e as CustomEvent));
    await settle();
    el.shadowRoot!.querySelector("button")!.click();
    await settle();
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
      quoteId: "q1",
      execution: "managed",
    });
    expect(onLocked).toHaveBeenCalledWith(lock);
    expect(events[0]!.detail.lockId).toBe("l1");
    expect(text(el)).toContain("Rate locked");
    // The guaranteed amount carries its currency, as on the quote.
    expect(el.shadowRoot!.querySelector(".amount")!.textContent).toMatch(/ EURC$/);
  });

  it("hands unsigned transactions to the host wallet before reporting the lock", async () => {
    fetchMock.mockResolvedValueOnce(respond(201, quote)).mockResolvedValueOnce(respond(201, lock));
    const el = mount({ execution: "unsigned" });
    const signed: unknown[] = [];
    el.onTransactions = async (txs) => {
      signed.push(...txs);
    };
    await settle();
    el.shadowRoot!.querySelector("button")!.click();
    await settle();
    expect(signed).toEqual(lock.transactions);
    expect(text(el)).toContain("Rate locked");
  });

  it("refuses unsigned execution with no signer", async () => {
    fetchMock.mockResolvedValueOnce(respond(201, quote)).mockResolvedValueOnce(respond(201, lock));
    const el = mount({ execution: "unsigned" });
    const errors: CustomEvent[] = [];
    el.addEventListener("certa-error", (e) => errors.push(e as CustomEvent));
    await settle();
    el.shadowRoot!.querySelector("button")!.click();
    await settle();
    expect(errors[0]!.detail.code).toBe("NO_SIGNER");
    const alert = el.shadowRoot!.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.hidden).toBe(false);
    expect(alert.textContent).toBe("Set onTransactions to sign with your wallet.");
  });

  it("shows the API error and retries on request", async () => {
    fetchMock
      .mockResolvedValueOnce(respond(422, { code: "KYB_REQUIRED", message: "Finish KYB first." }))
      .mockResolvedValueOnce(respond(201, quote));
    const el = mount();
    const errors: CustomEvent[] = [];
    el.addEventListener("certa-error", (e) => errors.push(e as CustomEvent));
    await settle();
    expect(errors[0]!.detail).toEqual({ code: "KYB_REQUIRED", message: "Finish KYB first." });
    expect(text(el)).toContain("Finish KYB first.");
    el.shadowRoot!.querySelector("button")!.click();
    await settle();
    expect(text(el)).toContain("9.18 EURC");
  });

  it("quotes on a page that is not a secure context (no crypto.randomUUID)", async () => {
    // Plain-HTTP host pages have crypto.getRandomValues but not crypto.randomUUID.
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    fetchMock.mockResolvedValueOnce(respond(201, quote));
    const el = mount();
    await settle();
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init.headers["idempotency-key"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(text(el)).toContain("9.18 EURC");
  });

  it("escapes text from attributes", async () => {
    fetchMock.mockResolvedValueOnce(respond(201, quote));
    const el = mount({ counterparty: "<img src=x onerror=alert(1)>" });
    await settle();
    expect(el.shadowRoot!.querySelector("img")).toBeNull();
    expect(text(el)).toContain("<img src=x onerror=alert(1)>");
  });

  it("refreshes the quote before it expires", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const soon = { ...quote, expiresAt: new Date(Date.now() + 30_000).toISOString() };
      fetchMock.mockImplementation(async () => respond(201, soon));
      mount();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(28_500);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
