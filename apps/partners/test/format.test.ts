import { describe, expect, it } from "vitest";
import {
  bpsLabel,
  faucetSentLine,
  formatTenor,
  formatUtc,
  keyInfo,
  markupEarnedNote,
  parseMarkupBps,
  parseTenor,
  parseUsdcNotional,
  rateLabel,
  safeNext,
  summariseLocks,
  usdWhole,
  widgetScript,
  widgetSnippet,
  WIDGET_UNPUBLISHED_NOTE,
} from "../lib/format";

const KEY = `sk_test_${"a".repeat(40)}`;
const MAX = 100_000_000_000n; // $100,000
const RANGE = { minSeconds: 3600, maxSeconds: 365 * 86_400 };

describe("keyInfo", () => {
  it("reads mode and the 12-character prefix", () => {
    expect(keyInfo(KEY)).toEqual({ mode: "test", prefix: "sk_test_aaaa" });
    expect(keyInfo(`  sk_live_${"B".repeat(40)} `)?.mode).toBe("live");
  });
  it("refuses anything not shaped like a key", () => {
    for (const k of [
      "",
      "sk_test_short",
      `ct_test_${"a".repeat(40)}`,
      `sk_test_${"a".repeat(39)}!`,
    ]) {
      expect(keyInfo(k)).toBeNull();
    }
  });
});

describe("safeNext", () => {
  it("keeps paths on this site and drops other origins", () => {
    expect(safeNext("/locks?status=active")).toBe("/locks?status=active");
    expect(safeNext("//evil.example")).toBe("/overview");
    expect(safeNext("/\\evil.example")).toBe("/overview");
    expect(safeNext("https://evil.example")).toBe("/overview");
    expect(safeNext(undefined)).toBe("/overview");
  });
  it("refuses control characters, backslashes and paths that resolve elsewhere", () => {
    expect(safeNext("/ok?x=1")).toBe("/ok?x=1");
    for (const next of [
      "/%09/evil.com",
      "/\t/evil.com",
      "//evil.com",
      "/\\evil.com",
      "https://evil.com",
      "/.//evil.com",
      "/%5Cevil.com",
      "evil.com",
    ]) {
      expect(safeNext(next), JSON.stringify(next)).toBe("/overview");
    }
  });
});

describe("markup", () => {
  it("labels basis points as percent without floats", () => {
    expect(bpsLabel(0)).toBe("0.00%");
    expect(bpsLabel(25)).toBe("0.25%");
    expect(bpsLabel(500)).toBe("5.00%");
  });
  it("accepts 0 to 500 whole bps only", () => {
    expect(parseMarkupBps("0")).toEqual({ ok: true, bps: 0 });
    expect(parseMarkupBps("500")).toEqual({ ok: true, bps: 500 });
    expect(parseMarkupBps("501").ok).toBe(false);
    expect(parseMarkupBps("2.5").ok).toBe(false);
    expect(parseMarkupBps("-1").ok).toBe(false);
  });
});

describe("parseUsdcNotional", () => {
  it("parses to exact minor units", () => {
    expect(parseUsdcNotional("10,000.50", MAX)).toEqual({ ok: true, minor: 10_000_500_000n });
    expect(parseUsdcNotional("0.000001", MAX)).toEqual({ ok: true, minor: 1n });
  });
  it("enforces the per-lock maximum and refuses zero and junk", () => {
    expect(parseUsdcNotional("100000", MAX).ok).toBe(true);
    const over = parseUsdcNotional("100000.000001", MAX);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toContain("$100,000");
    expect(parseUsdcNotional("0", MAX).ok).toBe(false);
    expect(parseUsdcNotional("1.0000001", MAX).ok).toBe(false);
    expect(parseUsdcNotional("ten", MAX).ok).toBe(false);
  });
});

describe("tenor", () => {
  it("converts hours and days within 1 hour to 365 days", () => {
    expect(parseTenor("1", "hours", RANGE)).toEqual({ ok: true, seconds: 3600 });
    expect(parseTenor("365", "days", RANGE)).toEqual({ ok: true, seconds: 31_536_000 });
    expect(parseTenor("0", "hours", RANGE).ok).toBe(false);
    expect(parseTenor("366", "days", RANGE).ok).toBe(false);
    expect(parseTenor("1.5", "days", RANGE).ok).toBe(false);
    expect(parseTenor("3", "weeks", RANGE).ok).toBe(false);
  });
  it("formats seconds as the largest whole unit", () => {
    expect(formatTenor(3600)).toBe("1 hour");
    expect(formatTenor(2_592_000)).toBe("30 days");
    expect(formatTenor(7200)).toBe("2 hours");
    expect(formatTenor(5400)).toBe("90 minutes");
  });
});

describe("display", () => {
  it("formats timestamps in UTC", () => {
    expect(formatUtc("2026-12-03T14:05:00.000Z")).toBe("3 Dec 2026, 14:05 UTC");
    expect(formatUtc(null)).toBe("—");
  });
  it("shows rates to at most 6 decimals", () => {
    expect(rateLabel("0.918042517")).toBe("0.918043 EURC per USDC");
    expect(rateLabel("0.92")).toBe("0.92 EURC per USDC");
  });
  it("shows whole dollars", () => {
    expect(usdWhole(MAX)).toBe("$100,000");
  });
});

describe("summariseLocks", () => {
  it("adds markup as bigint over locks created on-chain only", () => {
    const s = summariseLocks([
      { status: "active", partnerMarkup: "25000000" },
      { status: "settled", partnerMarkup: "9007199254740993" },
      { status: "pending", partnerMarkup: "1000000" },
      { status: "expired", partnerMarkup: "1000000" },
    ]);
    expect(s.total).toBe(4);
    expect(s.byStatus).toEqual({ active: 1, settled: 1, pending: 1, expired: 1 });
    expect(s.markupMinor).toBe(9_007_199_279_740_993n);
  });
});

describe("widgetSnippet", () => {
  it("uses the widget's real tag and attributes", () => {
    const s = widgetSnippet({
      script: { src: "https://cdn.example.com/weaveos-widget.js" },
      apiUrl: "http://localhost:4000",
      token: "ct_test_x",
      customerId: "c1",
      counterparty: "Acme",
    });
    expect(s).toContain("<weaveos-lock-button");
    for (const a of [
      'api-url="http://localhost:4000"',
      'token="ct_test_x"',
      'customer-id="c1"',
      "amount=",
      "tenor=",
    ]) {
      expect(s).toContain(a);
    }
  });
  it("loads the script only from the configured URL, with SRI when a hash is set", () => {
    const base = {
      apiUrl: "http://localhost:4000",
      token: "t",
      customerId: "c1",
      counterparty: "A",
    };
    expect(widgetSnippet({ ...base, script: null })).toBeNull();
    expect(WIDGET_UNPUBLISHED_NOTE).toBe(
      "The widget script URL is set when @weaveos/widget is published.",
    );
    expect(widgetScript({})).toBeNull();
    expect(widgetScript({ NEXT_PUBLIC_CERTA_WIDGET_URL: "" })).toBeNull();
    expect(
      widgetScript({ NEXT_PUBLIC_CERTA_WIDGET_URL: "http://cdn.example.com/w.js" }),
    ).toBeNull();
    expect(widgetScript({ NEXT_PUBLIC_CERTA_WIDGET_URL: "javascript:alert(1)" })).toBeNull();
    const plain = widgetScript({ NEXT_PUBLIC_CERTA_WIDGET_URL: "https://cdn.example.com/w.js" });
    expect(plain).toEqual({ src: "https://cdn.example.com/w.js" });
    const s1 = widgetSnippet({ ...base, script: plain })!;
    expect(s1).toContain('<script src="https://cdn.example.com/w.js"></script>');
    expect(s1).not.toContain("unpkg.com");
    expect(s1).not.toContain("integrity");
    const hash = `sha384-${"A".repeat(64)}`;
    const sri = widgetScript({
      NEXT_PUBLIC_CERTA_WIDGET_URL: "https://cdn.example.com/w.js",
      NEXT_PUBLIC_CERTA_WIDGET_INTEGRITY: hash,
    });
    expect(widgetSnippet({ ...base, script: sri })).toContain(
      `<script src="https://cdn.example.com/w.js" integrity="${hash}" crossorigin="anonymous"></script>`,
    );
    expect(
      widgetScript({
        NEXT_PUBLIC_CERTA_WIDGET_URL: "https://cdn.example.com/w.js",
        NEXT_PUBLIC_CERTA_WIDGET_INTEGRITY: 'x" onload="alert(1)',
      }),
    ).toEqual({ src: "https://cdn.example.com/w.js" });
  });
});

describe("faucetSentLine", () => {
  const grant = {
    wallet: "0x1234567890abcdef1234567890abcdef12345678",
    usdc: "15000000",
    eurc: "0",
    nextAvailableAt: "2026-12-05T10:00:00.000Z",
  };
  it("names only USDC when no EURC was sent", () => {
    const line = faucetSentLine(grant);
    expect(line).toBe("Sent 15.00 USDC to 0x1234…5678. Next grant from 5 Dec 2026, 10:00 UTC.");
    expect(line).not.toContain("EURC");
  });
  it("names EURC when the faucet sent some", () => {
    expect(faucetSentLine({ ...grant, eurc: "15000000" })).toContain(
      "Sent 15.00 USDC and 15.00 EURC to",
    );
  });
});

describe("markupEarnedNote", () => {
  it("says the sum is a floor when not every lock was read", () => {
    expect(markupEarnedNote(true)).toBe("Sum of your markup on locks created on-chain.");
    expect(markupEarnedNote(false)).toMatch(/^At least/);
  });
});
