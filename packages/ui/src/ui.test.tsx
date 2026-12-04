import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parseMoney } from "@certa/money";
import {
  AppHeader,
  Button,
  Input,
  LockSummary,
  Money,
  Select,
  StatusBadge,
  Table,
} from "./index.js";

describe("ui", () => {
  it("Money renders the formatted amount with tabular figures", () => {
    const html = renderToStaticMarkup(<Money value={parseMoney("9180", "EURC")} />);
    expect(html).toContain("€9,180.00");
    expect(html).toContain("tabular");
  });

  it("Button defaults to type=button", () => {
    expect(renderToStaticMarkup(<Button>Lock rate</Button>)).toContain('type="button"');
  });

  it("Input links its label and error for screen readers", () => {
    const html = renderToStaticMarkup(<Input id="amt" label="Amount" error="Too large" />);
    expect(html).toContain('for="amt"');
    expect(html).toContain('aria-describedby="amt-error"');
    expect(html).toContain('aria-invalid="true"');
  });

  it("StatusBadge labels every lock state", () => {
    expect(renderToStaticMarkup(<StatusBadge status="maturing" />)).toContain("Maturing soon");
  });

  it("Table shows the empty state", () => {
    const html = renderToStaticMarkup(
      <Table
        columns={[{ key: "a", header: "A", cell: () => null }]}
        rows={[]}
        rowKey={() => "x"}
        empty="No locks yet"
      />,
    );
    expect(html).toContain("No locks yet");
  });

  it("LockSummary shows the fee, deposit, date and counterparty next to the rate", () => {
    const html = renderToStaticMarkup(
      <LockSummary
        eyebrow="Example lock"
        headline="You receive"
        amount="€9,180.00"
        rate="0.9180 EURC per USDC"
        fee="$30.00"
        deposit="$500.00"
        settles="2 Jan 2027"
        counterparty="WeaveOS"
      />,
    );
    for (const s of ["Rate", "Fee", "Deposit", "Settles", "Counterparty", "WeaveOS"]) {
      expect(html).toContain(s);
    }
  });

  it("AppHeader names the app beside the wordmark", () => {
    const html = renderToStaticMarkup(<AppHeader name="WeaveOS" app="Runway Lock" homeHref="/" />);
    expect(html).toContain("Runway Lock");
    expect(html).toContain('aria-label="WeaveOS home"');
  });

  it("Select submits its value through a hidden input and shows the chosen label", () => {
    const html = renderToStaticMarkup(
      <Select
        id="country"
        name="country"
        defaultValue="FR"
        options={[
          { value: "DE", label: "Germany" },
          { value: "FR", label: "France" },
        ]}
      />,
    );
    expect(html).toContain('type="hidden" name="country" value="FR"');
    expect(html).toContain('id="country"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(">France<");
    expect(html).not.toContain("<select");
  });
});
