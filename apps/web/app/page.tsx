import { productName } from "@certa/config";
import { formatMoney } from "@certa/money";
import { HeroSection } from "../components/hero-section";
import { LiveHedge } from "../components/live-hedge";
import { ModuleStrip } from "../components/module-strip";
import { ProductSections } from "../components/product-sections";
import { RevealObserver } from "../components/reveal-observer";
import { SiteFooter } from "../components/site-footer";
import { SiteHeader } from "../components/site-header";
import { StatsFaq } from "../components/stats-faq";
import { HUNDRED_K, eurcPerUsdc, latest, swingData, swingOf } from "../lib/market";
import { siteTerms } from "../lib/terms";

export default function Home() {
  const name = productName();
  const spot = latest();
  const rate = eurcPerUsdc(spot.usdPerEur);
  const { swing } = swingOf(HUNDRED_K);
  const annualSwing = formatMoney(swing).replace(/\.\d{2}$/, "");

  return (
    <>
      <RevealObserver />
      <SiteHeader name={name} />
      <main id="top">
        <HeroSection />
        <LiveHedge />
        <ModuleStrip />
        <ProductSections
          rateScaled={rate.scaled.toString()}
          annualSwing={annualSwing}
          terms={siteTerms()}
          nowMs={Date.now()}
          swing={swingData()}
        />
        <StatsFaq />
      </main>
      <SiteFooter name={name} />
    </>
  );
}
