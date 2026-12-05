# @weaveos/widget

The WeaveOS Lock button: shows your customer a guaranteed USDC/EURC amount for one payment and
locks it on a click. A web component (`<weaveos-lock-button>`) with a React wrapper and a
script-tag build (about 3 KB gzipped).

## Get a customer token on your server

The widget never sees your API key. Your server creates a short-lived customer token, tied to
one customer and to your page's origin, and hands it to the page:

```ts
const { token } = await weaveos.customerTokens.create({
  customerId,
  origin: "https://shop.example.com",
});
```

## Script tag

```html
<script src="https://unpkg.com/@weaveos/widget@0.2.0/dist/weaveos-widget.js"></script>
<weaveos-lock-button
  api-url="https://sandbox-api.weaveos.xyz"
  token="ct_test_…"
  customer-id="…"
  amount="10000000"
  tenor="604800"
  terms-url="https://example.com/terms"
></weaveos-lock-button>
<script>
  document.querySelector("weaveos-lock-button").addEventListener("weaveos-locked", (e) => {
    console.log("locked", e.detail.lockId);
  });
</script>
```

## React

```tsx
import { LockButton } from "@weaveos/widget/react";

<LockButton
  apiUrl={apiUrl}
  token={token}
  customerId={customerId}
  amount="10000000"
  tenor={604800}
  onLocked={(lock) => save(lock.id)}
/>;
```

## Attributes

| Attribute      | Default     | Meaning                                                                 |
| -------------- | ----------- | ----------------------------------------------------------------------- |
| `api-url`      | (required)  | WeaveOS API base URL                                                    |
| `token`        | (required)  | Customer token (`ct_test_…`)                                            |
| `customer-id`  | (required)  | The customer the token is for                                           |
| `amount`       | (required)  | USDC notional in minor units (6 decimals)                               |
| `tenor`        | `604800`    | Seconds until settlement                                                |
| `pair`         | `USDC/EURC` | Currency pair                                                           |
| `side`         | `sell_base` | `sell_base` (deliver USDC, receive EURC) or `buy_base`                  |
| `execution`    | `managed`   | `managed` (sandbox) or `unsigned` (your wallet signs: `onTransactions`) |
| `theme`        | `auto`      | `light`, `dark` or `auto`                                               |
| `terms-url`    |             | Link to the terms shown under the button                                |
| `counterparty` | `WeaveOS`   | Who the customer locks with                                             |
| `locale`       | browser     | Number and date formatting                                              |

Events: `weaveos-locked` (`detail: { lockId, lock }`) and `weaveos-error` (`detail: { code, message }`).
The quote refreshes itself before it expires.

## Theming

Set CSS custom properties on the element: `--weaveos-accent`, `--weaveos-accent-fg`, `--weaveos-bg`,
`--weaveos-fg`, `--weaveos-muted`, `--weaveos-border`, `--weaveos-radius`, `--weaveos-font`. If you change
colours, keep text contrast at 4.5:1 or more.
