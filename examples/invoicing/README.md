# Example: invoicing

An invoice page where the customer locks the EUR amount of a USDC invoice with the WeaveOS Lock
button, and a webhook receiver that marks the invoice paid when the lock settles. One file,
Node's `http` module, no framework. MIT licence.

```bash
export WEAVEOS_API_URL=http://localhost:4000      # your sandbox API
export WEAVEOS_API_KEY=sk_test_…                  # from "Get a sandbox key"
export WEAVEOS_WEBHOOK_SECRET=…                   # from POST /v1/webhooks (optional locally)
pnpm --filter @certa/example-invoicing start
```

Use a fresh sandbox key: the faucet funds one wallet per organisation a day, and each run
makes a new test customer. The widget calls the API from the browser with a customer token that works only from this
page's origin (`APP_ORIGIN`, default `http://localhost:5050`). To receive webhooks
locally, expose `/webhooks/weaveos` through a tunnel and register that URL.
