import { describe, expect, it } from "vitest";
import { csvCell, csvRow, interestCsvHeader, interestCsvRow } from "./csv";
import type { SiteInterest } from "./types";

describe("csvCell", () => {
  it("leaves plain text alone", () => {
    expect(csvCell("Acme GmbH")).toBe("Acme GmbH");
    expect(csvCell(42)).toBe("42");
  });

  it("writes null and undefined as empty", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });

  it("quotes commas, quotes and line breaks, doubling inner quotes", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line 1\nline 2")).toBe('"line 1\nline 2"');
    expect(csvCell("cr\rlf")).toBe('"cr\rlf"');
  });

  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\tcmd", '=HYPERLINK("http://x")'])(
    "prefixes a formula-looking cell %j with an apostrophe",
    (v) => {
      expect(csvCell(v).replace(/^"/, "").startsWith("'")).toBe(true);
    },
  );

  it("prefixes before quoting, so the quote wraps the apostrophe", () => {
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csvCell("\rx")).toBe(`"'\rx"`);
  });

  it.each(["\uff1d1+1", "\uff0b1", "\uff0d1", "\uff20SUM(A1)"])(
    "prefixes the full-width formula start %j too",
    (v) => {
      expect(csvCell(v)).toBe(`'${v}`);
    },
  );

  it("quotes a semicolon, so Excel with a ';' list separator cannot split out a formula", () => {
    expect(csvCell("a;=1+1")).toBe('"a;=1+1"');
    expect(csvRow(["x;@SUM(A1)", "ok"])).toBe('"x;@SUM(A1)",ok\r\n');
  });

  it("does not touch the characters later in the cell", () => {
    expect(csvCell("a=b")).toBe("a=b");
    expect(csvCell("x@y.com")).toBe("x@y.com");
  });
});

describe("csvRow", () => {
  it("joins with commas and ends with CRLF", () => {
    expect(csvRow(["a", null, "b,c"])).toBe('a,,"b,c"\r\n');
  });
});

describe("site interest CSV", () => {
  const row: SiteInterest = {
    id: "si_1",
    kind: "demo",
    email: "=cmd@evil.test",
    company: "Acme, Inc.",
    volume: "-5",
    message: 'We "need" this\nsoon',
    locale: "en",
    source: null,
    createdAt: "2026-12-03T10:00:00.000Z",
  };

  it("writes the header in column order", () => {
    expect(interestCsvHeader()).toBe(
      "id,kind,email,company,volume,message,locale,source,createdAt\r\n",
    );
  });

  it("escapes and guards every field", () => {
    expect(interestCsvRow(row)).toBe(
      `si_1,demo,'=cmd@evil.test,"Acme, Inc.",'-5,"We ""need"" this\nsoon",en,,2026-12-03T10:00:00.000Z\r\n`,
    );
  });
});
