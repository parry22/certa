/**
 * English strings for the site's shared chrome: header, footer, navigation, calls to action
 * and form labels (W13). One file per locale; every other locale must have the same keys
 * (typed as `Messages` in lib/i18n.ts, checked by lib/i18n.test.ts).
 */
export const en = {
  nav: {
    label: "Primary",
    cryptoCompanies: "Crypto companies",
    agencies: "Agencies",
    platforms: "Platforms",
    pool: "Pool",
    pricing: "Pricing",
    security: "Security",
    compliance: "Compliance",
    blog: "Blog",
    apiDocs: "API Docs",
  },
  header: {
    home: "{name} home",
    openMenu: "Open menu",
    closeMenu: "Close menu",
    contact: "Contact",
  },
  cta: {
    lockRunway: "Lock your runway",
    bookDemo: "Book a demo",
    sandboxKey: "Get a sandbox key",
    poolWaitlist: "Join the pool waitlist",
  },
  hero: {
    title: "FX hedging,",
    titleLine2: "settled on-chain",
    subline:
      "Lock a USDC to EURC rate for an hour, a weekend or a year. Settled on Arc, 24/7 on testnet.",
  },
  footer: {
    tagline:
      "The forward FX layer for stablecoin payments. Rate locks, segregated escrow, and 24/7 settlement on testnet in one deterministic protocol.",
    notice:
      "Available to onboarded commercial entities subject to KYB verification. Indicative reference rates reflect live market pricing prior to execution.",
    testnet: "Running on Arc testnet (chain 5042002): test tokens only",
    solutions: "Solutions",
    product: "Product",
    platform: "Platform",
    governance: "Governance",
    liquidityPool: "Liquidity Pool",
    currencyHedging: "Currency Hedging",
    indicativePricing: "Indicative Pricing",
    treasuryPool: "Treasury & Pool",
    runwayApp: "Runway App",
    blog: "Blog",
    apiDocs: "API Docs",
    partnerPortal: "Partner Portal",
    contracts: "Contracts on Arc",
    complianceOverview: "Compliance Overview",
    security: "Security",
    terms: "Terms of Service",
    risk: "Risk Disclosure",
    licence: "Licence: to be confirmed",
    contact: "Contact",
  },
  legal: {
    licenceTitle: "Licence",
    licenceBody: "Licence: to be confirmed.",
  },
  form: {
    title: "Request institutional onboarding",
    intro: "Share your currency flows and target volume to receive dashboard and API access.",
    sent: "Request received. We'll get back to you.",
    email: "Work email",
    company: "Company",
    useCase: "Primary use case",
    volume: "Estimated monthly volume",
    submit: "Book a demo",
    sending: "Sending…",
    pickTime: "Pick a time",
  },
  draft: "Draft — for counsel to complete",
  locale: {
    label: "Language",
  },
};
