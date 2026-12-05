import { applyBps, convert, formatMoney, formatRate, parseMoney, parseRate } from "@certa/money";
import type { Money } from "@certa/money";
import { bpsPercent } from "./indicative";
import type { SiteTerms } from "./terms";

/**
 * Copy that states the fee or deposit, built from the site's terms (@certa/config) so a page
 * never shows a figure the platform does not apply. Pure: pages call `siteTerms()` on the
 * server and pass the result in. `site-copy.test.ts` fails if a page hard-codes them again.
 */
export type CopyTerms = Pick<SiteTerms, "feeBps" | "depositBps" | "counterparty">;

/** The hero's example lock: 100,000 USDC at an example rate, 30 days. */
const EXAMPLE_NOTIONAL = "100000";
const EXAMPLE_RATE = "0.918";
const EXAMPLE_DAYS = 30;

/** "$100,000" for whole amounts, "$45,900.50" otherwise. */
function short(m: Money): string {
  return formatMoney(m).replace(/\.00$/, "");
}

export interface HeroExample {
  notional: string;
  receive: string;
  rate: string;
  feePercent: string;
  fee: string;
  settles: string;
}

export function heroExample(terms: CopyTerms): HeroExample {
  const notional = parseMoney(EXAMPLE_NOTIONAL, "USDC");
  const rate = parseRate(EXAMPLE_RATE, "USDC", "EURC");
  const feePercent = bpsPercent(terms.feeBps);
  return {
    notional: short(notional),
    receive: short(convert(notional, rate, "floor")),
    rate: `${formatRate(rate, 4)} EURC per USDC`,
    feePercent,
    fee: short(applyBps(notional, BigInt(terms.feeBps), "ceil")),
    settles: `${EXAMPLE_DAYS} days after locking`,
  };
}

/** The home page's fee figure and the FAQ answer on pricing. */
export function feeCopy(terms: Pick<CopyTerms, "feeBps">): {
  figure: string;
  faqPricing: string;
  comparison: string;
} {
  const fee = bpsPercent(terms.feeBps);
  return {
    figure: fee,
    faqPricing: `Each EIP-712 signed quote reflects live spot liquidity, forward rate differentials, and a transparent fee starting from ${fee} shown up front.`,
    comparison: `From ${fee}, zero settlement spread (partner markup may apply)`,
  };
}
