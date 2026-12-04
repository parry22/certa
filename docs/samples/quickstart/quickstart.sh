#!/bin/sh
# Quickstart: from a sandbox key to a settled lock, with curl and jq.
# Run: WEAVEOS_API_URL=https://… WEAVEOS_API_KEY=sk_test_… sh quickstart.sh
set -eu
API="$WEAVEOS_API_URL"
KEY="$WEAVEOS_API_KEY"

post() { # post PATH JSON
  curl -sS --fail-with-body -X POST "$API$1" \
    -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
    -H "Idempotency-Key: $(uuidgen)" -d "$2"
}
get() { curl -sS --fail-with-body "$API$1" -H "Authorization: Bearer $KEY"; }
wait_until() { # wait_until PATH JQ_TEST
  i=0
  until [ "$(get "$1" | jq -r "$2")" = true ]; do
    i=$((i + 1)); [ "$i" -lt 60 ] || { echo "timed out on $1" >&2; exit 1; }; sleep 2
  done
}

# 1. A customer, with a test wallet WeaveOS holds for them (sandbox only).
CUSTOMER=$(post /v1/customers '{"name":"Acme GmbH","country":"DE","managedWallet":true}' | jq -r .id)
post "/v1/customers/$CUSTOMER/kyb" '{"company":"Acme GmbH","country":"DE"}' >/dev/null
wait_until "/v1/customers/$CUSTOMER" '.kybStatus == "approved"'

# 2. Test USDC for the wallet, once a day. The grant depends on the deployment:
#    5 USDC in the hosted sandbox.
post /v1/sandbox/faucet "{\"customerId\":\"$CUSTOMER\"}" >/dev/null

# 3. A quote: sell 3 USDC for EURC in one hour, at a guaranteed rate.
QUOTE=$(post /v1/quotes "{\"pair\":\"USDC/EURC\",\"side\":\"sell_base\",\"usdcNotional\":\"3000000\",\"tenorSeconds\":3600,\"customerId\":\"$CUSTOMER\"}")
echo "$QUOTE" | jq '{rate, receiveAmount, fee}'

# 4. Lock it. "managed" signs with the customer's sandbox wallet.
LOCK=$(post /v1/locks "{\"quoteId\":\"$(echo "$QUOTE" | jq -r .id)\",\"execution\":\"managed\"}" | jq -r .id)
wait_until "/v1/locks/$LOCK" '.status == "active"'

# 5. Skip the hour: time travel to maturity, then settle.
post "/v1/sandbox/locks/$LOCK/advance" '{"to":"maturity"}' >/dev/null
post "/v1/locks/$LOCK/settle" '{"execution":"managed"}' >/dev/null

# 6. Listen for lock.settled (here by polling events; see "Handle webhooks safely").
wait_until "/v1/events?type=lock.settled&limit=100" "[.data[].data.id] | index(\"$LOCK\") != null"
echo "Settled: lock $LOCK"
