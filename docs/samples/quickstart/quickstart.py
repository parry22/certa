"""Quickstart: from a sandbox key to a settled lock.

Run: WEAVEOS_API_URL=https://... WEAVEOS_API_KEY=sk_test_... python quickstart.py
"""

import os

from weaveos import WeaveOS

with WeaveOS(os.environ["WEAVEOS_API_KEY"], base_url=os.environ["WEAVEOS_API_URL"]) as weaveos:
    # 1. A customer, with a test wallet WeaveOS holds for them (sandbox only).
    customer = weaveos.customers.create(name="Acme GmbH", country="DE", managedWallet=True)
    weaveos.customers.start_kyb(customer["id"], company="Acme GmbH", country="DE")
    weaveos.customers.wait_for_kyb(customer["id"])  # about 5 seconds in the sandbox

    # 2. Test USDC for the wallet, once a day. The grant depends on the deployment:
    #    5 USDC in the hosted sandbox.
    weaveos.sandbox.faucet(customer["id"])

    # 3. A quote: sell 3 USDC for EURC in one hour, at a guaranteed rate.
    quote = weaveos.quotes.create(
        pair="USDC/EURC",
        side="sell_base",
        usdcNotional="3000000",  # 3 USDC, in minor units (6 decimals)
        tenorSeconds=3600,
        customerId=customer["id"],
    )
    print(f"Rate {quote['rate']}: {quote['receiveAmount']} EURC minor units, fee {quote['fee']}")

    # 4. Lock it. "managed" signs with the customer's sandbox wallet.
    lock = weaveos.locks.create(quote["id"], execution="managed")
    weaveos.locks.wait_for(lock["id"], ("active",))

    # 5. Skip the hour: time travel to maturity, then settle.
    weaveos.sandbox.advance(lock["id"], "maturity")
    weaveos.locks.settle(lock["id"], execution="managed")

    # 6. Listen for lock.settled (here by polling events; see "Handle webhooks safely").
    settled = weaveos.events.wait_for("lock.settled", lambda e: e["data"]["id"] == lock["id"])
    print(f"Settled: {settled['type']} for lock {lock['id']}")
