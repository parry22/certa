#!/bin/sh
# The quote-to-settle flow from curl (Phase 4 acceptance), with a managed testnet wallet.
#
#   e2e-curl.sh create            customer, KYB, quote, lock (twice with one Idempotency-Key)
#   e2e-curl.sh settle <lockId>   after maturity: settle and wait for lock.settled
#
# Needs the API, indexer and keeper running against the same chain and database.
#   CERTA_API_URL   default http://127.0.0.1:4000
#   CERTA_API_KEY   an sk_test_ key; on a local run `pnpm --filter @certa/api dev:key` makes one
#   NOTIONAL        USDC minor units, default 1000000 ($1, decision P14)
#   TENOR           seconds, default 3600 (the shortest tenor)
#   RPC_URL         default http://127.0.0.1:8545; the local chain is funded with anvil calls,
#                   any other chain waits for someone to fund the managed wallet
set -eu
API="${CERTA_API_URL:-http://127.0.0.1:4000}"
KEY="${CERTA_API_KEY:?Set CERTA_API_KEY (local: pnpm --filter @certa/api dev:key)}"
NOTIONAL="${NOTIONAL:-1000000}"
TENOR="${TENOR:-3600}"
RPC="${RPC_URL:-http://127.0.0.1:8545}"
USDC=0x3600000000000000000000000000000000000000
# Anvil's well-known account 0: a public test key, only ever used on the local chain.
ANVIL_KEY_0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80

say() { printf '\n== %s\n' "$*" >&2; }
fail() { printf 'FAILED: %s\n' "$*" >&2; exit 1; }

# api METHOD PATH [BODY [IDEMPOTENCY_KEY]]: prints the body; the status goes to $STATUS_FILE
# and the response headers to $HEADERS_FILE (api runs in a subshell, so files, not variables).
STATUS_FILE=$(mktemp)
HEADERS_FILE=$(mktemp)
BODY_FILE=$(mktemp)
trap 'rm -f "$STATUS_FILE" "$HEADERS_FILE" "$BODY_FILE"' EXIT
api() {
  if [ "$1" = POST ]; then
    body="${3:-}"
    [ -n "$body" ] || body='{}'
    curl -sS -X POST "$API$2" -H "Authorization: Bearer $KEY" \
      -H "Content-Type: application/json" -H "Idempotency-Key: ${4:-$(uuidgen)}" \
      -D "$HEADERS_FILE" -o "$BODY_FILE" -w '%{http_code}' -d "$body" >"$STATUS_FILE"
  else
    curl -sS "$API$2" -H "Authorization: Bearer $KEY" \
      -D "$HEADERS_FILE" -o "$BODY_FILE" -w '%{http_code}' >"$STATUS_FILE"
  fi
  cat "$BODY_FILE"
}
expect_status() {
  got=$(cat "$STATUS_FILE")
  case " $1 " in *" $got "*) ;; *) fail "$2: HTTP $got: $3" ;; esac
}

# poll SECONDS PATH JQ_FILTER: until the filter is true.
poll() {
  end=$(($(date +%s) + $1))
  while :; do
    body=$(api GET "$2")
    [ "$(printf '%s' "$body" | jq -r "$3")" = true ] && { printf '%s' "$body"; return 0; }
    [ "$(date +%s)" -ge "$end" ] && fail "timed out waiting for $3 on $2: $body"
    sleep 3
  done
}

rpc() {
  curl -sS "$RPC" -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}" | jq -r '.result'
}

# USDC balance in minor units (6 decimals) of an address.
usdc_balance() {
  data="0x70a08231000000000000000000000000$(printf '%s' "$1" | sed 's/^0x//' | tr 'A-F' 'a-f')"
  hex=$(rpc eth_call "[{\"to\":\"$USDC\",\"data\":\"$data\"},\"latest\"]")
  printf '%d' "$hex"
}

# A freshly started local chain has an empty pool, which refuses every lock: deposit 10,000
# USDC from anvil's public account 0 when it holds under 1,000. Local chain only.
seed_local_pool() {
  pool=$(jq -r '.contracts.CertaPool // .CertaPool' "$(dirname "$0")/../../../contracts/deployments/31337.json")
  assets=$(cast call --rpc-url "$RPC" "$pool" 'totalAssets()(uint256)' | cut -d' ' -f1)
  [ "$assets" -ge 1000000000 ] && return 0
  echo "seeding the local pool $pool with 10,000 USDC"
  anvil0=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
  rpc anvil_setBalance "[\"$anvil0\",\"0x43c33c1937564800000\"]" >/dev/null # 20,000 USDC, gas too
  for call in "$USDC approve(address,uint256) $pool 10000000000" \
    "$pool deposit(uint256,address) 10000000000 $anvil0"; do
    # shellcheck disable=SC2086
    cast send --rpc-url "$RPC" --private-key "$ANVIL_KEY_0" --gas-price 40gwei \
      --priority-gas-price 1gwei $call >/dev/null
  done
}

create() {
  say "Customer with a managed wallet"
  customer=$(api POST /v1/customers "{\"name\":\"E2E Co\",\"country\":\"DE\",\"wallets\":[\"0x$(openssl rand -hex 20)\"],\"managedWallet\":true}")
  expect_status 201 "create customer" "$customer"
  cid=$(printf '%s' "$customer" | jq -r .id)
  wallet=$(printf '%s' "$customer" | jq -r .managedWallet)
  echo "customer $cid, managed wallet $wallet"

  say "KYB (the keeper approves on LockManager, then the customer)"
  kyb=$(api POST "/v1/customers/$cid/kyb" '{"company":"E2E Co GmbH","country":"DE"}')
  expect_status 200 "start KYB" "$kyb"
  # The mock provider decides after CERTA_MOCK_KYB_DELAY_SECONDS (default 5 minutes).
  poll 420 "/v1/customers/$cid" '.kybStatus == "approved"' >/dev/null
  echo "approved"

  say "Funding the managed wallet"
  need=$((NOTIONAL * 12 / 10 + 500000)) # delivery, deposit, fee and gas, with room to spare
  case "$RPC" in
    *127.0.0.1* | *localhost*)
      # Arc's USDC is the native balance (18 decimals): set it directly. Local chain only.
      rpc anvil_setBalance "[\"$wallet\",\"0x3635c9adc5dea00000\"]" >/dev/null # 1,000 USDC
      seed_local_pool
      # Quotes live 30 seconds by our clock; LockManager checks them by the chain's. A time
      # jump left on the local chain (evm_increaseTime survives) makes every quote expired.
      ahead=$(($(printf '%d' "$(rpc eth_getBlockByNumber '["latest",false]' | jq -r .timestamp)") - $(date +%s)))
      [ "$ahead" -le 10 ] || fail "the local chain is ${ahead}s ahead of this clock: restart it (contracts/scripts/anvil.sh) and redeploy (pnpm contracts:deploy:local)"
      ;;
    *)
      echo "Send at least $need USDC minor units (and some for gas) to $wallet on the testnet."
      echo "Waiting for the balance…"
      ;;
  esac
  end=$(($(date +%s) + 1800))
  while [ "$(usdc_balance "$wallet")" -lt "$need" ]; do
    [ "$(date +%s)" -ge "$end" ] && fail "the managed wallet was not funded"
    sleep 5
  done
  echo "balance $(usdc_balance "$wallet") USDC minor units"

  say "Quote: sell $NOTIONAL USDC minor units for EURC, $TENOR s"
  quote=$(api POST /v1/quotes "{\"pair\":\"USDC/EURC\",\"side\":\"sell_base\",\"usdcNotional\":\"$NOTIONAL\",\"tenorSeconds\":$TENOR,\"customerId\":\"$cid\",\"wallet\":\"$wallet\"}")
  expect_status 201 "quote" "$quote"
  qid=$(printf '%s' "$quote" | jq -r .id)
  printf '%s' "$quote" | jq '{id, rate, receiveAmount, fee, deposit, maturity, expiresAt}'

  say "Lock, managed execution, then the same request again with the same Idempotency-Key"
  idem=$(uuidgen)
  lock=$(api POST /v1/locks "{\"quoteId\":\"$qid\",\"execution\":\"managed\"}" "$idem")
  expect_status 201 "lock" "$lock"
  lid=$(printf '%s' "$lock" | jq -r .id)
  printf '%s' "$lock" | jq '{id, status, submitted}'
  again=$(api POST /v1/locks "{\"quoteId\":\"$qid\",\"execution\":\"managed\"}" "$idem")
  expect_status 201 "lock replay" "$again"
  grep -qi '^idempotent-replayed: true' "$HEADERS_FILE" || fail "the replay was not marked Idempotent-Replayed"
  [ "$(printf '%s' "$again" | jq -r .id)" = "$lid" ] || fail "the replay returned another lock"
  echo "replay returned the same lock $lid"

  say "Waiting for the chain (indexer)"
  active=$(poll 180 "/v1/locks/$lid" '.status == "active"')
  printf '%s' "$active" | jq '{id, status, maturity, chain}'
  count=$(api GET "/v1/locks?customerId=$cid" | jq '.data | length')
  [ "$count" = 1 ] || fail "expected one lock for the customer, found $count"

  maturity=$(printf '%s' "$active" | jq -r .maturity)
  say "Created. After $maturity run: $0 settle $lid"
}

settle() {
  lid="${1:?usage: e2e-curl.sh settle <lockId>}"
  say "Settling $lid"
  res=$(api POST "/v1/locks/$lid/settle" '{"execution":"managed"}')
  expect_status 200 "settle" "$res"
  printf '%s' "$res" | jq '{id, status, submitted}'
  say "Waiting for the chain (indexer)"
  poll 180 "/v1/locks/$lid" '.status == "settled"' | jq '{id, status, closedAt, chain}'
  say "Events for this lock"
  api GET "/v1/events?limit=50" |
    jq --arg id "$lid" '[.data[] | select(.data.id == $id) | {type, createdAt}]'
}

case "${1:-}" in
  create) create ;;
  settle) shift; settle "$@" ;;
  *) echo "usage: e2e-curl.sh create | settle <lockId>" >&2; exit 2 ;;
esac
