# @certa-fx/widget

The WeaveOS Lock button: shows your customer a guaranteed USDC/EURC amount for one payment and
locks it on a click. A web component (`<certa-lock-button>`) with a React wrapper and a
script-tag build (about 3 KB gzipped).

## Get a customer token on your server

The widget never sees your API key. Your server creates a short-lived customer token, tied to
one customer and to your page's origin, and hands it to the page:

```ts
const { token } = await certa.customerTokens.create({
  customerId,
  origin: "https://shop.example.com",
});
```

## Script tag

```html
<script src="https://unpkg.com/@certa-fx/widget@0.2.0/dist/certa-widget.js"></script>
<certa-lock-button
  api-url="https://sandbox-api.example.com"
  token="ct_test_…"
  customer-id="…"
  amount="10000000"
  tenor="604800"
  terms-url="https://example.com/terms"
></certa-lock-button>
<script>
  document.querySelector("certa-lock-button").addEventListener("certa-locked", (e) => {
    console.log("locked", e.detail.lockId);
  });
</script>
```

## React

```tsx
import { LockButton } from "@certa-fx/widget/react";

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

Events: `certa-locked` (`detail: { lockId, lock }`) and `certa-error` (`detail: { code, message }`).
The quote refreshes itself before it expires.

## Theming

Set CSS custom properties on the element: `--certa-accent`, `--certa-accent-fg`, `--certa-bg`,
`--certa-fg`, `--certa-muted`, `--certa-border`, `--certa-radius`, `--certa-font`. If you change
colours, keep text contrast at 4.5:1 or more.
