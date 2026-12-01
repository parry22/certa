/**
 * Real records from Arc testnet (chain 5042002), shown on the landing page as proof.
 * Lock 1 on the current LockManager: created and settled by the end-to-end script on
 * 2026-12-01 (UTC). Every value here was read back from the chain; see docs/decisions.md,
 * "Testnet redeploy (2026-12-02)".
 */
export const EXPLORER = "https://explorer.testnet.arc.io";

export const CONTRACTS = {
  LockManager: "0xC02E072328C2469Dee00E07AF5585E76322bd2b4",
  Settlement: "0x9ED14Edd0e56544e16D41620d7fF2537B27019d7",
  CertaPool: "0x2B5021910134a107616A5B70c62743A39cd8EC79",
  CollateralEscrow: "0xA8Cff77Fa0A0F42df628c419d07891035Ba6e1CD",
  RiskManager: "0x3ba04bE2DD38C27ECb55A09EA993E0F9D974F347",
  OracleAdapter: "0xFda87B16e7D608B52754FFB6a109a1d123520433",
  FeeRouter: "0x88b74AC6b2840f3FD7d92A442d9be5b5fa645694",
} as const;

export const TOKENS = {
  USDC: "0x3600000000000000000000000000000000000000",
  EURC: "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a",
} as const;

export const LOCK_ONE = {
  id: 1,
  customer: "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E",
  pairId: "0x632b6c495dda07182f13645b38f84cd9de4249c2d6cfba08153471b11c6f99a6",
  side: "SELL_BASE",
  deliverAmount: "5000000",
  receiveAmount: "4590000",
  rate: "918000000000000000",
  fee: "15000",
  deposit: "250000",
  reserve: "500000",
  quoteExpiry: 1796154459,
  maturity: 1796154579,
  nonce: "1796153859",
  signature:
    "0xddb3f2a817884971dd6d9ddc2fce7cc5e9e182770884a804d36b2b933482e2b81a1ca8f2fe176eae8b030dd7ae73a94e088fb49d2730771aa75f864d8c486e0a1b",
  kyb: {
    tx: "0x5a60f16a182d02fc385d1092c2af3248e91c50fd6916cfea4f6ed2421e4d4d7c",
  },
  created: {
    tx: "0x6a559e92c8a25fa3c3553bae6858122ac66619aba727d72b4a781a6ad17a3923",
    block: 75106730,
    at: 1796153884,
  },
  settled: {
    tx: "0xa62bc04aed10ad60ece1918a85ebba761b41fffe6ad7e1b1fb7e100e0d0f3458",
    block: 75108211,
    at: 1796154636,
  },
} as const;

export function short(hex: string, head = 6, tail = 4): string {
  return `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

export function txUrl(hash: string): string {
  return `${EXPLORER}/tx/${hash}`;
}

export function addressUrl(address: string): string {
  return `${EXPLORER}/address/${address}`;
}

/** "1 Dec 2026, 19:38 UTC" */
export function utc(seconds: number): string {
  const d = new Date(seconds * 1000);
  const date = d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const time = d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `${date}, ${time} UTC`;
}
