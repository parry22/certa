# weaveos

Python client for the [WeaveOS API](https://docs.weaveos.xyz): guaranteed-rate USDC/EURC locks on
Arc.

```python
from weaveos import WeaveOS

with WeaveOS("sk_test_...", base_url="https://sandbox-api.weaveos.xyz") as weaveos:
    quote = weaveos.quotes.create(
        pair="USDC/EURC",
        side="sell_base",
        usdcNotional="10000000",
        tenorSeconds=3600,
        customerId=customer_id,
    )
    lock = weaveos.locks.create(quote["id"], execution="managed")
```

- Every POST carries an Idempotency-Key, kept across retries.
- 429, 5xx, 409 `IDEMPOTENCY_KEY_IN_USE` and network failures are retried with backoff,
  honouring Retry-After (a Retry-After over 60 seconds is raised, not slept through).
- The API does not repeat one-time secrets on a replay. If a retried `webhooks.create`,
  `webhooks.rotate_secret` or `customer_tokens.create` comes back as a replay without its
  secret, the client raises `WeaveOSError` with code `SECRET_NOT_REPLAYED`.
- `verify_webhook(raw_body, header, secret)` checks the `WeaveOS-Signature` header.

Version 0.x: the API may still change.
