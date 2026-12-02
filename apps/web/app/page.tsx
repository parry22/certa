import Image from "next/image";
import Link from "next/link";
import { productName } from "@certa/config";
import { formatMoney } from "@certa/money";
import { BuiltOn } from "../components/built-on";
import { Commands } from "../components/commands";
import { Demo } from "../components/demo";
import { CrossfadePrints } from "../components/prints";
import { Reveal } from "../components/reveal";
import { Stages } from "../components/stages";
import { TypeLock } from "../components/type-lock";
import { LINKS } from "../lib/links";
import { HUNDRED_K, SOURCE, eurcPerUsdc, latest, swingOf } from "../lib/market";
import { CONTRACTS, addressUrl } from "../lib/testnet";
import chart1908 from "../public/images/atlantic-cables-1908.jpg";
import cableSample from "../public/images/cable-sample-submarine-telegraph-atlantic-shore-end.jpg";
import coiling from "../public/images/coiling-the-cable-in-the-large-tanks.jpg";
import greatEastern from "../public/images/great-eastern-cable-laying-1-harper-s.jpg";

function ecbDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const FAQ = [
  {
    q: "What if the rate moves my way?",
    a: "You still receive the locked amount. That is the trade: a known number instead of a chance. You can exit early at a signed price.",
  },
  {
    q: "Do I change my bank or exchange?",
    a: "No. Keep your bank, exchange and wallets. A lock only needs an address on Arc holding USDC.",
  },
  {
    q: "Where is my money held?",
    a: "In contracts on Arc, recorded per lock, never on our balance sheet. No role can withdraw a customer deposit.",
  },
  {
    q: "What does it cost?",
    a: "One fee from 0.30% of the amount, shown in the quote before you accept. Nothing is taken at settlement.",
  },
  {
    q: "Who can use it?",
    a: "Businesses, after KYB, where our licensed partner can serve them. Testnet today, with test USDC and EURC.",
  },
];

export default function Home() {
  const name = productName();
  const spot = latest();
  const rate = eurcPerUsdc(spot.usdPerEur);
  const { swing } = swingOf(HUNDRED_K);

  return (
    <>
      <Reveal />
      <header className="nav wrap">
        <div className="nav__left">
          <a href="#top" className="nav__mark" aria-label={`${name}, home`}>
            {name}
          </a>
          <nav className="nav__links" aria-label="Main">
            <a href="#how-it-works">How it works</a>
            <a href="#capabilities">Capabilities</a>
            <a href={LINKS.docs}>Docs</a>
          </nav>
        </div>
        <a className="button" href="#demo">
          Book a demo
        </a>
      </header>

      <main id="top">
        {/* hero: two prints in a dark room */}
        <section className="hero wrap" aria-labelledby="hero-title">
          <CrossfadePrints
            prints={[
              {
                src: greatEastern,
                alt: "Harper's Weekly, 1865: the Great Eastern laying the Atlantic telegraph cable.",
              },
              {
                src: coiling,
                alt: "Coiling the Atlantic cable in the tanks at Greenwich, 1865, by Robert Charles Dudley.",
              },
              {
                src: chart1908,
                alt: "Chart of eight Atlantic telegraph cables from America to Ireland, England and France, 1908.",
              },
            ]}
          />
          <div className="print print--small">
            <Image
              src={cableSample}
              alt="Cross-section of the 1865 Atlantic telegraph cable."
              fill
              sizes="(max-width: 700px) 30vw, 12vw"
            />
          </div>
          <h1 id="hero-title" className="hero__title">
            FX hedging,
            <br />
            settled on-chain
          </h1>
          <p className="hero__line">
            Lock a USDC to EURC rate for an hour, a weekend or a year. Settled on Arc, 24/7.
          </p>
        </section>

        <TypeLock
          rateScaled={rate.scaled.toString()}
          rateDate={ecbDate(spot.date)}
          now={`${spot.date}T12:00:00Z`}
        />

        {/* figures */}
        <section className="section wrap figures" aria-labelledby="figures-title">
          <div className="figures__rows">
            <h2 id="figures-title" className="figures__title">
              Rates move. Locks don&rsquo;t.
            </h2>
            <dl>
              {(
                [
                  [
                    formatMoney(swing).replace(/\.\d{2}$/, ""),
                    <>
                      moved on one $100,000 payment last year, at{" "}
                      <a className="link" href={SOURCE.url} target="_blank" rel="noreferrer">
                        ECB reference rates
                      </a>
                      .
                    </>,
                  ],
                  ["0.00", "between the locked and the paid amount on lock 1, on Arc testnet."],
                  ["24/7", "settlement on Arc, weekends and holidays included."],
                  ["30 s", "to quote and lock, where a bank desk takes days."],
                  ["5–10%", "deposit, held per lock in escrow no one can withdraw."],
                ] as const
              ).map(([fig, line], i) => (
                <div key={fig} className="figures__row rise" style={{ ["--i" as string]: i }}>
                  <dt>{fig}</dt>
                  <dd>{line}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="figures__film rise" style={{ ["--i" as string]: 2 }}>
            <video
              autoPlay
              muted
              loop
              playsInline
              preload="metadata"
              poster="/video/ocean-night-poster.jpg"
              aria-hidden="true"
            >
              <source src="/video/ocean-night.webm" type="video/webm" />
            </video>
          </div>
        </section>

        <Stages />

        <Commands />

        <BuiltOn
          lead="Built on Arc, designed to work with"
          names={[
            "USDC",
            "EURC",
            "Circle StableFX",
            "Aave V4",
            "Uniswap v4",
            "Chainlink",
            "Pyth",
            "Circle CCTP",
            "Circle Gateway",
          ]}
        />

        {/* questions: every answer open */}
        <section id="faq" className="section wrap faq" aria-labelledby="faq-title">
          <div className="faq__row">
            <h2 id="faq-title" className="faq__q faq__q--head">
              Questions
            </h2>
          </div>
          {FAQ.map((f, i) => (
            <div className="faq__row rise" key={f.q} style={{ ["--i" as string]: i % 2 }}>
              <h3 className="faq__q">{f.q}</h3>
              <p className="faq__a">{f.a}</p>
            </div>
          ))}
          <p className="faq__draft small muted">Draft answers, pending legal review.</p>
        </section>

        <Demo inbox={LINKS.accessEmail} runway={LINKS.runway} />
      </main>

      <footer className="footer">
        <div className="footer__cols">
          <div>
            <p>Product</p>
            <a href="#how-it-works">How it works</a>
            <a href="#capabilities">Capabilities</a>
            <a href="#faq">Questions</a>
          </div>
          <div>
            <p>Developers</p>
            <a href={LINKS.docs}>API docs</a>
            <a href={addressUrl(CONTRACTS.LockManager)} target="_blank" rel="noreferrer">
              Contracts on Arc
            </a>
            <a href={LINKS.runway}>Testnet app</a>
          </div>
          <div>
            <p>Company</p>
            <a href="#demo">Book a demo</a>
            <Link href="/legal">Legal (draft)</Link>
            <Link href="/legal#privacy">Privacy</Link>
          </div>
          <div>
            <p>Pictures</p>
            <span>
              Harper&rsquo;s Weekly 1865 and Wilkinson 1908 via Wikimedia Commons; R. C. Dudley, The
              Met, CC0; cable sample, Museums Victoria, CC BY 4.0; NASA.
            </span>
          </div>
        </div>
        <p className="footer__mark" aria-hidden="true">
          {name}
        </p>
        <p className="footer__legal">
          Testnet only. Nothing here is an offer of derivatives. © {new Date().getFullYear()} {name}
          .
        </p>
      </footer>
    </>
  );
}
