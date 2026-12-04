# @weaveos/sdk

TypeScript client for the [WeaveOS API](https://docs.weaveos.xyz): guaranteed-rate USDC/EURC locks
on Arc. No runtime dependencies: it uses `fetch` and Web Crypto, so it runs in Node 20+, Deno,
Bun, edge runtimes and browsers.

Version 0.x: the API may still change.

## Install

```bash
npm install @weaveos/sdk
```

The package is ESM only.

## Create a client

```ts
import { WeaveOS } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!, // sk_test_… from the sandbox
  baseUrl: process.env.WEAVEOS_API_URL!, // your sandbox API URL
});
```

Options: `maxRetries` (default 2), `timeoutMs` per attempt (default 30 000), and `fetch` to
supply your own fetch.

## Quote, then lock

```ts
const quote = await weaveos.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "10000000", // 10 USDC in minor units (6 decimals)
  tenorSeconds: 3600,
  customerId,
});
// The quote is firm for 30 seconds.
const lock = await weaveos.locks.create({ quoteId: quote.id, execution: "managed" });
await weaveos.locks.waitFor(lock.id, ["active"]);
```

Lists return one page (`data`, `hasMore`, `nextCursor`). `weaveos.paginate` walks all of them:

```ts
for await (const l of weaveos.paginate((p) => weaveos.locks.list({ ...p, status: "active" }))) {
  console.log(l.id);
}
```

## Verify webhooks

Pass the raw request body, before any JSON parsing, and the `WeaveOS-Signature` header:

```ts
import { constructEvent } from "@weaveos/sdk";

// For example with a fetch-style Request:
const rawBody = await request.text();
const event = await constructEvent(rawBody, request.headers.get("weaveos-signature"), secret);
```

`constructEvent` throws when the signature does not match or is older than 5 minutes; answer 400. `verifyWebhook` returns a boolean instead. During a secret rotation, pass both secrets as
an array.

`webhooks.create` and `webhooks.rotateSecret` return the signing secret once. Store it then.

## Errors, idempotency and retries

- Errors are thrown as `WeaveOSError` with `status`, `code` (for example `QUOTE_EXPIRED`),
  `message`, `field` and `requestId`.
- Every POST sends an `Idempotency-Key`: a fresh UUID per call unless you pass
  `{ idempotencyKey }`. Retries of that call reuse the same key, so the API does the work once.
- 429, 5xx, `409 IDEMPOTENCY_KEY_IN_USE` and network failures are retried up to `maxRetries`
  times with exponential backoff, or after the `Retry-After` seconds the API sends. A
  `Retry-After` over 60 seconds (for example the faucet's once per 24 hours) is thrown at once
  instead of waited out.
- Other 4xx errors are not retried.
- The API does not repeat one-time secrets when it replays a stored response. If a retried
  `webhooks.create`, `webhooks.rotateSecret` or `customerTokens.create` comes back as a replay
  without its secret or token, the client throws `WeaveOSError` with code `SECRET_NOT_REPLAYED`.
  Rotate the webhook secret, or create a new token.

## Licence

MIT
