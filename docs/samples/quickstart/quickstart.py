"""Quickstart: from a sandbox key to a settled lock.

Run: CERTA_API_URL=https://... CERTA_API_KEY=sk_test_... python quickstart.py
"""

import os

from certa import Certa

with Certa(os.environ["CERTA_API_KEY"], base_url=os.environ["CERTA_API_URL"]) as certa:
    # 1. A customer, with a test wallet WeaveOS holds for them (sandbox only).
    customer = certa.customers.create(name="Acme GmbH", country="DE", managedWallet=True)
    certa.customers.start_kyb(customer["id"], company="Acme GmbH", country="DE")
    certa.customers.wait_for_kyb(customer["id"])  # about 5 seconds in the sandbox

    # 2. Test USDC for the wallet, once a day. The grant depends on the deployment:
    #    5 USDC in the hosted sandbox.
    certa.sandbox.faucet(customer["id"])

    # 3. A quote: sell 3 USDC for EURC in one hour, at a guaranteed rate.
    quote = certa.quotes.create(
        pair="USDC/EURC",
        side="sell_base",
        usdcNotional="3000000",  # 3 USDC, in minor units (6 decimals)
        tenorSeconds=3600,
        customerId=customer["id"],
    )
    print(f"Rate {quote['rate']}: {quote['receiveAmount']} EURC minor units, fee {quote['fee']}")

    # 4. Lock it. "managed" signs with the customer's sandbox wallet.
    lock = certa.locks.create(quote["id"], execution="managed")
    certa.locks.wait_for(lock["id"], ("active",))

    # 5. Skip the hour: time travel to maturity, then settle.
    certa.sandbox.advance(lock["id"], "maturity")
    certa.locks.settle(lock["id"], execution="managed")

    # 6. Listen for lock.settled (here by polling events; see "Handle webhooks safely").
    settled = certa.events.wait_for("lock.settled", lambda e: e["data"]["id"] == lock["id"])
    print(f"Settled: {settled['type']} for lock {lock['id']}")
