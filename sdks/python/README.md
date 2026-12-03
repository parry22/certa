# certa

Python client for the [Certa API](https://docs.certa.xyz): guaranteed-rate USDC/EURC locks on
Arc.

```python
from certa import Certa

with Certa("sk_test_...", base_url="https://sandbox.example.com") as certa:
    quote = certa.quotes.create(
        pair="USDC/EURC",
        side="sell_base",
        usdcNotional="10000000",
        tenorSeconds=3600,
        customerId=customer_id,
    )
    lock = certa.locks.create(quote["id"], execution="managed")
```

- Every POST carries an Idempotency-Key, kept across retries.
- 429, 5xx and network failures are retried with backoff, honouring Retry-After.
- `verify_webhook(raw_body, header, secret)` checks the `Certa-Signature` header.

Version 0.x: the API may still change.
