/**
 * The API examples on this page, as data. Every request and response here matches
 * packages/api-spec/openapi.yaml: sites/docs/test/apps-docs.test.ts validates each one against
 * the spec's own schema for that operation, and fails on any path, field or event name the
 * spec does not have. The spec has no `example`s of its own, so these are one sandbox lock's
 * records, consistent from quote to settlement.
 */

export interface Example {
  method: "GET" | "POST";
  /** The spec's path template, for example `/v1/locks/{id}/preview`. */
  path: string;
  summary: string;
  /** The value of `{id}` in the request. */
  id?: string;
  query?: Record<string, string>;
  idempotencyKey?: string;
  body?: Record<string, unknown>;
  status: number;
  response: Record<string, unknown>;
  /** Beside any rate: the fee, deposit, date and counterparty (the brief's rule). */
  terms?: string;
}

/** Every webhook event, in the spec's order (`EventType`). */
export const EVENT_TYPES = [
  "quote.expired",
  "lock.created",
  "lock.maturing",
  "lock.settled",
  "lock.cancelled",
  "lock.defaulted",
  "lock.drawdown",
  "deposit.low",
  "customer.kyb_updated",
  "hedge_rule.fired",
  "hedge_rule.failed",
  "hedge_rule.due",
] as const;

const CUSTOMER_ID = "3b241101-e2bb-4255-8caf-4136c566a962";
const QUOTE_ID = "8f14e45f-ceea-467a-9d1b-b3c8f9a6c2d1";
const LOCK_ID = "c9bf9e57-1685-4c89-bafb-ff5af830be8a";
const WALLET = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";
const SIGNER = "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4";
const CHAIN_ID = 5042002; // Arc testnet
const USDC = "0x3600000000000000000000000000000000000000";
const LOCK_MANAGER = "0x617F906e5Cbf1481af3Ac1c295672dB3e5E28FeD";
const SETTLEMENT = "0xE549BB68c122789c2951feD2c55AECAD8cFeeED4";

// Calldata as the API encodes it for these terms (services/api LOCK_ABI, on-chain lock id 42).
// The signatures and hashes are placeholders, not real ones.
const HEX = {
  digest: "0x0cf5a1f58879fc138979ea3e474c3a00db44856e69d1ff29c0e4b56c88c7217c",
  sig: "0x4f9ec1e6cd4c73f17dc7b7c3c34032bc3abb4c22e3344a66fbe524f3dd8cf92b9997469b57dc8fda0487a6ea6a5e89e8f6fb6d3d9b806e07147f46d4141cff6bec",
  approveLock:
    "0x095ea7b3000000000000000000000000617f906e5cbf1481af3ac1c295672db3e5e28fed000000000000000000000000000000000000000000000000000000002114a0c0",
  createLock:
    "0x69b766000000000000000000000000008ba1f109551bd432803012645ac136ddd64dba720000000000000000000000008ba1f109551bd432803012645ac136ddd64dba72632b6c495dda07182f13645b38f84cd9de4249c2d6cfba08153471b11c6f99a6000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000002540be40000000000000000000000000000000000000000000000000000000002221906800000000000000000000000000000000000000000000000000cb6ff0bb73680000000000000000000000000000000000000000000000000000000000001c9c38000000000000000000000000000000000000000000000000000000000017d7840000000000000000000000000000000000000000000000000000000001dcd6500000000000000000000000000000000000000000000000000000000006b3902e0000000000000000000000000000000000000000000000000000000006b1175fe0000000000000000000000000000000000000000000000000000000000000007ab00011cfdc880dd81d476e4149226f16efd07123fe817468a39166a81e93d0900000000000000000000000000000000000000000000000000000000000001e000000000000000000000000000000000000000000000000000000000000000414f9ec1e6cd4c73f17dc7b7c3c34032bc3abb4c22e3344a66fbe524f3dd8cf92b9997469b57dc8fda0487a6ea6a5e89e8f6fb6d3d9b806e07147f46d4141cff6bec00000000000000000000000000000000000000000000000000000000000000",
  approveSettle:
    "0x095ea7b3000000000000000000000000e549bb68c122789c2951fed2c55aecad8cfeeed400000000000000000000000000000000000000000000000000000002540be400",
  settle: "0x8df82800000000000000000000000000000000000000000000000000000000000000002a",
  cancel:
    "0xff27d3e7000000000000000000000000000000000000000000000000000000000000002a000000000000000000000000000000000000000000000000000000000000002a0000000000000000000000000000000000000000000000000000000002756cd0000000000000000000000000000000000000000000000000000000006b25043e000000000000000000000000000000000000000000000000000000000000000900000000000000000000000000000000000000000000000000000000000000c0000000000000000000000000000000000000000000000000000000000000004143c8d00a55d7d4aea10b42bb527cc6ddd1116221f3f6926b8d1c0bedc9d7483e2203fcbd88d76cfad4f8169ce9d82c48ce168ea95abd7bd344222ff4f91c83971c00000000000000000000000000000000000000000000000000000000000000",
  createTx: "0xab9adab916dc1507fc6fddab4362b14ef1830b0f40d801f81eb0c218e0354109",
};

/** 10,000 USDC sold for EURC over 30 days, with a 0.25% partner markup. */
const TERMS = {
  pair: "USDC/EURC",
  side: "sell_base",
  wallet: WALLET,
  receiver: WALLET,
  usdcNotional: "10000000000",
  deliverAmount: "10000000000",
  receiveAmount: "9162000000",
  rate: "0.9162",
  fee: "30000000",
  partnerMarkup: "25000000",
  deposit: "500000000",
  maturity: "2027-01-02T14:00:00Z",
};

const TERMS_LINE =
  "Rate 0.9162 EURC per USDC: 10,000 USDC delivered for 9,162 EURC on 2 Jan 2027, 14:00 UTC. " +
  "Fee 30 USDC, partner markup 25 USDC, deposit 500 USDC. Counterparty: WeaveOS (testnet).";

const LOCK_BASE = {
  id: LOCK_ID,
  mode: "test",
  quoteId: QUOTE_ID,
  customerId: CUSTOMER_ID,
  // Your own label from POST /v1/locks (null when none was sent); filter with
  // GET /v1/locks?reference=. Every example here is the same lock, so it carries the label.
  reference: "Payroll Jan 2027",
  ...TERMS,
  createdAt: "2026-12-03T14:00:05Z",
  closedAt: null,
};

export const EXAMPLES: Example[] = [
  {
    method: "POST",
    path: "/v1/customers",
    summary: "Create the end customer and register the wallet they lock from.",
    idempotencyKey: "customer-acme-001",
    body: { externalId: "acme-001", name: "Acme GmbH", country: "DE", wallets: [WALLET] },
    status: 201,
    response: {
      id: CUSTOMER_ID,
      mode: "test",
      externalId: "acme-001",
      name: "Acme GmbH",
      country: "DE",
      wallets: [WALLET],
      managedWallet: null,
      kybStatus: "not_started",
      createdAt: "2026-12-03T13:58:00Z",
    },
  },
  {
    method: "GET",
    path: "/v1/rates",
    summary: "Indicative rates per tenor. No commitment and no signature.",
    query: {
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "10000000000",
      tenorSeconds: "3600,2592000",
    },
    status: 200,
    response: {
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "10000000000",
      spot: "0.9180",
      asOf: "2026-12-03T14:00:00Z",
      rates: [
        {
          tenorSeconds: 3600,
          rate: "0.9171",
          receiveAmount: "9171000000",
          fee: "30000000",
          deposit: "500000000",
        },
        {
          tenorSeconds: 2592000,
          rate: "0.9162",
          receiveAmount: "9162000000",
          fee: "30000000",
          deposit: "500000000",
        },
      ],
    },
    terms:
      "Indicative. Each rate comes with its fee (30 USDC) and deposit (500 USDC); the date is now plus tenorSeconds (1 hour, 30 days). Counterparty: WeaveOS (testnet).",
  },
  {
    method: "POST",
    path: "/v1/quotes",
    summary: "A firm, signed quote, valid for 30 seconds. Needs the quote scope.",
    idempotencyKey: "quote-acme-001-2027-01-02",
    body: {
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "10000000000",
      tenorSeconds: 2592000,
      customerId: CUSTOMER_ID,
      markupBps: 25,
    },
    status: 201,
    response: {
      id: QUOTE_ID,
      mode: "test",
      customerId: CUSTOMER_ID,
      ...TERMS,
      expiresAt: "2026-12-03T14:00:30Z",
      createdAt: "2026-12-03T14:00:00Z",
      status: "open",
      signature: { digest: HEX.digest, signature: HEX.sig, signer: SIGNER },
    },
    terms: TERMS_LINE,
  },
  {
    method: "POST",
    path: "/v1/locks",
    summary:
      "Accept the quote. The lock is pending until the customer's wallet sends these transactions and the chain confirms it. reference is your own label (optional, never on-chain).",
    idempotencyKey: "lock-acme-001-2027-01-02",
    body: { quoteId: QUOTE_ID, execution: "unsigned", reference: "Payroll Jan 2027" },
    status: 201,
    response: {
      ...LOCK_BASE,
      status: "pending",
      openedAt: null,
      chain: { chainId: CHAIN_ID, lockId: null, createTx: null, closeTx: null },
      transactions: [
        {
          chainId: CHAIN_ID,
          to: USDC,
          data: HEX.approveLock,
          value: "0",
          description:
            "Approve LockManager to take the deposit and fee: 555000000 USDC minor units.",
        },
        {
          chainId: CHAIN_ID,
          to: LOCK_MANAGER,
          data: HEX.createLock,
          value: "0",
          description: "Create the lock with the signed quote (before the quote expires).",
        },
      ],
      submitted: [],
    },
    terms: TERMS_LINE,
  },
  {
    method: "GET",
    path: "/v1/locks/{id}/preview",
    summary: "Read-only: what settling pays, compared with a market rate you pass.",
    id: LOCK_ID,
    query: { marketRate: "0.9100" },
    status: 200,
    response: {
      lockId: LOCK_ID,
      deliverAmount: "10000000000",
      receiveAmount: "9162000000",
      lockedRate: "0.9162",
      marketRate: "0.9100",
      valueAtMarket: "9100000000",
      gainVsMarket: "62000000",
    },
    terms: TERMS_LINE,
  },
  {
    method: "POST",
    path: "/v1/locks/{id}/cancel",
    summary:
      "Exit early at a signed price, valid 30 seconds. The deposit pays the cost first; previewOnly returns the price alone. Send the previewed cost as maxCost: if the price has risen, the API answers 422 PRICE_MOVED and changes nothing.",
    id: LOCK_ID,
    idempotencyKey: "cancel-acme-001-2026-12-18",
    body: { execution: "unsigned", maxCost: "41250000" },
    status: 200,
    response: {
      lockId: LOCK_ID,
      cost: "41250000",
      refund: "458750000",
      extraDue: "0",
      expiresAt: "2026-12-18T10:00:30Z",
      transactions: [
        {
          chainId: CHAIN_ID,
          to: LOCK_MANAGER,
          data: HEX.cancel,
          value: "0",
          description: "Cancel the lock at the signed cost (within 30 seconds).",
        },
      ],
      submitted: [],
    },
  },
  {
    method: "POST",
    path: "/v1/locks/{id}/settle",
    summary:
      "From maturity: deliver the USDC and receive the locked EURC. WeaveOS also settles once the delivery is approved.",
    id: LOCK_ID,
    idempotencyKey: "settle-acme-001-2027-01-02",
    body: { execution: "unsigned" },
    status: 200,
    response: {
      ...LOCK_BASE,
      status: "active",
      openedAt: "2026-12-03T14:00:12Z",
      chain: { chainId: CHAIN_ID, lockId: "42", createTx: HEX.createTx, closeTx: null },
      transactions: [
        {
          chainId: CHAIN_ID,
          to: USDC,
          data: HEX.approveSettle,
          value: "0",
          description: "Approve Settlement to take the delivery: 10000000000 minor units.",
        },
        {
          chainId: CHAIN_ID,
          to: SETTLEMENT,
          data: HEX.settle,
          value: "0",
          description: "Settle: deliver, receive the locked amount and get the deposit back.",
        },
      ],
      submitted: [],
    },
    terms: TERMS_LINE,
  },
];

/** The example as a curl command against `apiUrl`. */
export function curl(e: Example, apiUrl: string): string {
  const path = e.id ? e.path.replace("{id}", e.id) : e.path;
  const qs = e.query
    ? "?" +
      Object.entries(e.query)
        .map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%2C/g, ",")}`)
        .join("&")
    : "";
  const lines = [
    `curl ${e.method === "POST" ? "-X POST " : ""}"${apiUrl}${path}${qs}"`,
    `  -H "Authorization: Bearer sk_test_..."`,
  ];
  if (e.method === "POST") {
    lines.push(`  -H "Idempotency-Key: ${e.idempotencyKey ?? "<a new UUID>"}"`);
    lines.push(`  -H "Content-Type: application/json"`);
    lines.push(`  -d '${JSON.stringify(e.body ?? {}, null, 2).replace(/\n/g, "\n  ")}'`);
  }
  return lines.join(" \\\n");
}

/** JSON for display, with calldata and signatures longer than a hash shortened. */
export function pretty(value: unknown): string {
  return JSON.stringify(
    value,
    (_k, v: unknown) =>
      typeof v === "string" && /^0x[0-9a-fA-F]{65,}$/.test(v)
        ? `${v.slice(0, 10)}…${v.slice(-8)}`
        : v,
    2,
  );
}
