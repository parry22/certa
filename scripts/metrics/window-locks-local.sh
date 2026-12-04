#!/bin/sh
# The window-locks metric (scripts/metrics/window-locks.ts) on a fresh local sandbox stack: its
# own Arc chain (arc-anvil forking Arc testnet, on WINDOW_PROOF_CHAIN_PORT, default 8645, so a
# dev chain on :8545 is left alone), the sandbox contracts with the window contracts
# (DeploySandbox, then DeploySandboxWindowLocks), a database of its own, and the API, indexer
# and keeper. It runs the proof for a sell_base and a buy_base lock on managed sandbox wallets,
# and a sell_base lock signed by the customer's own wallet.
#
# Needs: Postgres and Redis (`docker compose up -d`) and Arc Foundry. DATABASE_URL and
# REDIS_URL come from the environment, else docker-compose.yml's local defaults; .env is never
# read (it may hold testnet keys). DATABASE_URL's user must be able to create databases. Local
# chain only: it signs with anvil's well-known account 0. Takes about two minutes.
set -eu
cd "$(dirname "$0")/../.."

CHAIN_PORT="${WINDOW_PROOF_CHAIN_PORT:-8645}"
RPC="http://127.0.0.1:$CHAIN_PORT"
ANVIL_KEY_0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
# A new wallet for the unsigned run, the customer's own (anvil's other well-known accounts are
# blocked by Arc's USDC on the fork). Local only; never funded anywhere else.
OWN_KEY=$(arc-cast wallet new --json | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0))[0].private_key)')
USDC=0x3600000000000000000000000000000000000000
EURC=0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a
DATABASE_URL="${DATABASE_URL:-postgresql://certa:certa@127.0.0.1:54329/certa}"
REDIS_URL="${REDIS_URL:-redis://127.0.0.1:63799}"
NAME="${WINDOW_PROOF_DB:-certa_window_proof}"
DB="${DATABASE_URL%/*}/$NAME"
LOGS="${WINDOW_PROOF_LOGS:-$(mktemp -d)}"
mkdir -p "$LOGS"
PORT="${WINDOW_PROOF_API_PORT:-4300}"
API="http://127.0.0.1:$PORT"
PIDS=""
# The services run under npx and tsx: stop each with everything it started.
kill_tree() { for c in $(pgrep -P "$1"); do kill_tree "$c"; done; kill "$1" 2>/dev/null || true; }
cleanup() { for p in $PIDS; do kill_tree "$p"; done; }
trap cleanup EXIT INT TERM

echo "== Local Arc chain on :$CHAIN_PORT (logs in $LOGS)"
arc-anvil --network arc --chain-id 31337 --port "$CHAIN_PORT" \
  --fork-url "${ARC_TESTNET_RPC_URL:-https://rpc.testnet.arc.io}" --silent >"$LOGS/anvil.log" 2>&1 &
PIDS="$PIDS $!"
i=0
until arc-cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -gt 60 ] && { echo "The chain did not start"; cat "$LOGS/anvil.log"; exit 1; }
  sleep 1
done
[ "$(arc-cast chain-id --rpc-url "$RPC")" = 31337 ] || { echo "Not the local chain"; exit 1; }

echo "== Sandbox contracts, then the window contracts"
START_BLOCK=$(arc-cast block-number --rpc-url "$RPC")
forge_script() {
  # Anvil account 0 deploys (the services sign with it locally); never a testnet key.
  (cd contracts && unset DEPLOYER_PRIVATE_KEY && arc-forge script "$1" --rpc-url "$RPC" \
    --broadcast --with-gas-price 40gwei --priority-gas-price 1gwei >>"$LOGS/deploy.log" 2>&1) ||
    { echo "$1 failed"; tail -30 "$LOGS/deploy.log"; exit 1; }
}
forge_script script/DeploySandbox.s.sol
forge_script script/DeploySandboxWindowLocks.s.sol
DEPLOYMENTS=contracts/deployments/31337-sandbox.json
POOL=$(node -p "require('./$DEPLOYMENTS').CertaPool")
WS=$(node -p "require('./$DEPLOYMENTS').WindowSettlement")
echo "WindowLockManager $(node -p "require('./$DEPLOYMENTS').WindowLockManager"), WindowSettlement $WS"

send() { arc-cast send --rpc-url "$RPC" --private-key "$ANVIL_KEY_0" --gas-price 40gwei --priority-gas-price 1gwei "$@" >/dev/null; }
ME=$(arc-cast wallet address --private-key "$ANVIL_KEY_0")
# Test USDC (the gas token) for the pool seed, the faucet and the float, and 1,000 test EURC
# (Circle FiatToken keeps balances in mapping slot 9; the fork's accounts hold none).
arc-cast rpc --rpc-url "$RPC" anvil_setBalance "$ME" "$(arc-cast to-hex 1000000000000000000000000)" >/dev/null
arc-cast rpc --rpc-url "$RPC" anvil_setStorageAt "$EURC" "$(arc-cast index address "$ME" 9)" \
  "$(arc-cast to-uint256 1000000000)" >/dev/null
send "$USDC" 'approve(address,uint256)' "$POOL" 10000000000
send "$POOL" 'deposit(uint256,address)' 10000000000 "$ME"
# WindowSettlement's own float (the deployer holds TREASURY): 100 EURC and 100 USDC.
send "$EURC" 'approve(address,uint256)' "$WS" 100000000
send "$WS" 'fundFloat(address,uint256)' "$EURC" 100000000
send "$USDC" 'approve(address,uint256)' "$WS" 100000000
send "$WS" 'fundFloat(address,uint256)' "$USDC" 100000000
# The own wallet holds 100 test USDC for its (unsigned) lock.
arc-cast rpc --rpc-url "$RPC" anvil_setBalance "$(arc-cast wallet address --private-key "$OWN_KEY")" \
  "$(arc-cast to-hex 100000000000000000000)" >/dev/null

echo "== Database (fresh): $NAME"
admin_sql() {
  echo "$1" | (cd packages/db && MIGRATE_DATABASE_URL="${DATABASE_URL%/*}/postgres" \
    node_modules/.bin/prisma db execute --stdin >/dev/null)
}
admin_sql "DROP DATABASE IF EXISTS \"$NAME\" WITH (FORCE)"
admin_sql "CREATE DATABASE \"$NAME\""
(cd packages/db && MIGRATE_DATABASE_URL="$DB" node_modules/.bin/prisma migrate deploy >"$LOGS/migrate.log")

echo "== Services"
export DATABASE_URL="$DB" REDIS_URL="${WINDOW_PROOF_REDIS_URL:-${REDIS_URL%/}/4}"
export CERTA_ENV=local CERTA_DEPLOYMENT=sandbox CERTA_RPC_URL="$RPC"
export CERTA_MOCK_KYB_DELAY_SECONDS=5 KEEPER_KYB_INTERVAL_S=3 KEEPER_SETTLE_INTERVAL_S=5
for s in api indexer keeper; do
  # HEALTH_PORT=0: any free port, so a dev stack already running here does not clash.
  (cd "services/$s" && PORT="$PORT" HEALTH_PORT=0 INDEXER_START_BLOCK="$START_BLOCK" \
    exec npx tsx src/index.ts >"$LOGS/$s.log" 2>&1) &
  PIDS="$PIDS $!"
done
i=0
until curl -sf "$API/health" >/dev/null; do
  i=$((i + 1)); [ "$i" -gt 60 ] && { echo "API did not start"; tail -20 "$LOGS/api.log"; exit 1; }
  sleep 1
done

# A sandbox key (an organisation of its own) per run: the faucet grants once a day each.
key() {
  curl -sf -X POST "$API/v1/sandbox/signup" -H 'content-type: application/json' \
    -H "idempotency-key: window-proof-$1-$(date +%s)-$$" -d "{\"email\":\"window-proof-$1@example.test\"}" |
    node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).apiKey.secret)'
}

failed=0
# Managed sandbox wallets both ways, then the customer's own wallet signing (as hosted, with
# WINDOW_PROOF_WALLET_KEY): sell_base only, as that wallet holds no EURC.
for run in ${WINDOW_PROOF_RUNS:-sell_base buy_base own_wallet}; do
  echo "== Proof: $run"
  side=$run wallet=""
  [ "$run" = own_wallet ] && side=sell_base wallet="$OWN_KEY"
  # The metric's result file goes with the logs (one folder per run), not into docs/metrics.
  if CERTA_API_URL="$API" CERTA_API_KEY="$(key "$run")" WINDOW_PROOF_RPC_URL="$RPC" \
    METRICS_OUT_DIR="$LOGS/results-$run" WINDOW_PROOF_SIDE="$side" WINDOW_PROOF_WALLET_KEY="$wallet" \
    npx tsx scripts/metrics/window-locks.ts; then
    echo "ok    window locks ($run)"
  else
    echo "FAIL  window locks ($run)"; failed=1
  fi
done
if [ "$failed" != 0 ]; then
  for s in api indexer keeper; do echo "-- $s"; tail -20 "$LOGS/$s.log"; done
  exit 1
fi
