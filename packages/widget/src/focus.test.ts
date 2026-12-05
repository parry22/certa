// @vitest-environment happy-dom
// Keyboard focus and screen-reader announcements across state changes. The widget re-quotes
// about every 28 seconds; a keyboard user on "Lock rate" (or any other control) must stay there.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type WeaveOSLockButton, defineLockButton } from "./element.js";

const base = {
  rate: "0.918",
  deliverAmount: "10000000",
  fee: "20000",
  partnerMarkup: "0",
  deposit: "500000",
  maturity: "2026-12-10T12:00:00.000Z",
  side: "sell_base",
};
const lock = {
  id: "l1",
  status: "pending",
  maturity: base.maturity,
  receiveAmount: "9180000",
  deliverAmount: "10000000",
  rate: "0.918",
  fee: "20000",
  transactions: [],
  submitted: [],
};

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Each quote is firm for 30 s and guarantees 1 cent more than the one before. */
function quotes() {
  let n = 0;
  return async () => {
    n += 1;
    return respond(201, {
      ...base,
      id: `q${n}`,
      receiveAmount: String(9_180_000 + (n - 1) * 10_000),
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });
  };
}

function mount(attrs: Record<string, string> = {}) {
  const el = document.createElement("weaveos-lock-button") as WeaveOSLockButton;
  const all = {
    "api-url": "https://api.test",
    token: "ct_test_abc",
    "customer-id": "c1",
    amount: "10000000",
    "terms-url": "https://t.test",
    ...attrs,
  };
  for (const [k, v] of Object.entries(all)) el.setAttribute(k, v);
  document.body.append(el);
  return el;
}

const root = (el: WeaveOSLockButton) => el.shadowRoot!;
const button = (el: WeaveOSLockButton) => root(el).querySelector("button")!;
const liveRegion = (el: WeaveOSLockButton) => root(el).querySelector('[role="status"]')!;
/** The guaranteed amount on show (the shadow root may keep other views hidden). */
const amount = (el: WeaveOSLockButton) =>
  [...root(el).querySelectorAll(".amount")].find((n) => !n.closest("[hidden]"))?.textContent;

describe("<weaveos-lock-button> focus across updates", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    defineLockButton();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fetchMock = vi.fn(quotes());
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("keeps focus on Lock rate through a re-quote", async () => {
    const el = mount();
    await vi.advanceTimersByTimeAsync(0);
    const lockButton = button(el);
    lockButton.focus();
    expect(root(el).activeElement).toBe(lockButton);

    await vi.advanceTimersByTimeAsync(28_500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(amount(el)).toBe("9.19 EURC");
    expect(button(el)).toBe(lockButton);
    expect(root(el).activeElement).toBe(lockButton);
    expect(document.activeElement).toBe(el);
    expect(lockButton.textContent).toBe("Lock rate");
    expect(lockButton.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("keeps focus on every clock tick until and through the re-quote", async () => {
    const el = mount();
    await vi.advanceTimersByTimeAsync(0);
    const lockButton = button(el);
    lockButton.focus();
    for (let s = 1; s <= 30; s++) {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(root(el).activeElement, `after ${s} s`).toBe(lockButton);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps focus on another control (the Terms link) through a re-quote", async () => {
    const el = mount();
    await vi.advanceTimersByTimeAsync(0);
    const terms = root(el).querySelector("a")!;
    terms.focus();
    expect(root(el).activeElement).toBe(terms);

    await vi.advanceTimersByTimeAsync(28_500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(root(el).querySelector("a")).toBe(terms);
    expect(root(el).activeElement).toBe(terms);
  });

  it("announces a new quote in one polite live region that persists, without moving focus", async () => {
    const el = mount();
    await vi.advanceTimersByTimeAsync(0);
    const region = liveRegion(el);
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toContain("9.18 EURC");
    const lockButton = button(el);
    lockButton.focus();

    await vi.advanceTimersByTimeAsync(28_500);
    expect(liveRegion(el)).toBe(region);
    expect(root(el).querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(region.textContent).toContain("9.19 EURC");
    expect(root(el).activeElement).toBe(lockButton);
  });

  it("does not render the tree again while waiting for the next quote", async () => {
    const el = mount();
    await vi.advanceTimersByTimeAsync(0);
    const seen: MutationRecord[] = [];
    const observer = new MutationObserver((records) => seen.push(...records));
    observer.observe(root(el), { childList: true, subtree: true });
    await vi.advanceTimersByTimeAsync(20_000);
    observer.disconnect();
    expect(seen).toEqual([]);
  });

  it("moves focus from Try again to the same button, now Lock rate, after a retry", async () => {
    fetchMock.mockImplementationOnce(async () =>
      respond(422, { code: "KYB_REQUIRED", message: "Finish KYB first." }),
    );
    const el = mount();
    await vi.advanceTimersByTimeAsync(0);
    const retry = button(el);
    expect(retry.textContent).toBe("Try again");
    retry.focus();
    retry.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(amount(el)).toBe("9.18 EURC");
    expect(root(el).activeElement).toBe(retry);
    expect(retry.textContent).toBe("Lock rate");
  });

  it("keeps focus inside the widget when the lock replaces the button", async () => {
    fetchMock
      .mockImplementationOnce(quotes())
      .mockImplementationOnce(async () => respond(201, lock));
    const el = mount();
    await vi.advanceTimersByTimeAsync(0);
    const lockButton = button(el);
    lockButton.focus();
    lockButton.click();
    expect(root(el).activeElement).toBe(lockButton);
    expect(lockButton.textContent).toBe("Locking…");
    await vi.advanceTimersByTimeAsync(0);
    const focused = root(el).activeElement as HTMLElement | null;
    expect(focused?.textContent).toBe("Rate locked");
    expect(liveRegion(el).textContent).toBe("Rate locked.");
  });
});
