#!/bin/sh
# Run every docs sample against a fresh sandbox-mode stack (decision X14): the sandbox
# contracts on the local Arc chain, a database of its own, and the API, indexer and keeper.
# Each sample gets its own sandbox key, as a reader would.
#
# Needs: Postgres and Redis (`docker compose up -d`, or the CI services), Arc Foundry, and a
# local Arc chain on :8545 (`pnpm --filter @certa/contracts dev`). Local chain only: it signs
# with anvil's well-known account 0.
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a

RPC=http://127.0.0.1:8545
ANVIL_KEY_0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
USDC=0x3600000000000000000000000000000000000000
DB="${DATABASE_URL%/*}/${SAMPLES_DB:-certa_samples}"
LOGS="${SAMPLES_LOGS:-$(mktemp -d)}"
mkdir -p "$LOGS"
PORT="${SAMPLES_API_PORT:-4100}"
API="http://127.0.0.1:$PORT"
PIDS=""
cleanup() { for p in $PIDS; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT INT TERM

echo "== Sandbox contracts"
START_BLOCK=$(arc-cast block-number --rpc-url "$RPC")
# Deploy with anvil account 0, as the services sign with it locally (never the testnet key
# that .env may hold; see contracts/scripts/e2e.sh).
(cd contracts && unset DEPLOYER_PRIVATE_KEY && pnpm -s deploy:sandbox:local >"$LOGS/deploy.log" 2>&1)
POOL=$(node -p "require('./contracts/deployments/31337-sandbox.json').CertaPool")
send() { arc-cast send --rpc-url "$RPC" --private-key "$ANVIL_KEY_0" --gas-price 40gwei --priority-gas-price 1gwei "$@" >/dev/null; }
ME=$(arc-cast wallet address --private-key "$ANVIL_KEY_0")
# Arc's USDC is the native gas token (18 decimals natively, 6 through the ERC-20 interface):
# top account 0 up to 1,000,000 test USDC for the pool seed and the faucet. Local chain only.
arc-cast rpc --rpc-url "$RPC" anvil_setBalance "$ME" "$(arc-cast to-hex 1000000000000000000000000)" >/dev/null
send "$USDC" 'approve(address,uint256)' "$POOL" 10000000000
send "$POOL" 'deposit(uint256,address)' 10000000000 "$ME"

echo "== Database (fresh): ${SAMPLES_DB:-certa_samples}"
# One statement per call: DROP DATABASE cannot run inside a transaction block.
admin_sql() {
  echo "$1" | (cd packages/db && MIGRATE_DATABASE_URL="${DATABASE_URL%/*}/postgres" \
    node_modules/.bin/prisma db execute --stdin >/dev/null)
}
admin_sql "DROP DATABASE IF EXISTS \"${SAMPLES_DB:-certa_samples}\" WITH (FORCE)"
admin_sql "CREATE DATABASE \"${SAMPLES_DB:-certa_samples}\""
(cd packages/db && MIGRATE_DATABASE_URL="$DB" node_modules/.bin/prisma migrate deploy >"$LOGS/migrate.log")

echo "== Services (logs in $LOGS)"
export DATABASE_URL="$DB" REDIS_URL="${SAMPLES_REDIS_URL:-${REDIS_URL%/}/2}" CERTA_DEPLOYMENT=sandbox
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

key() {
  curl -sf -X POST "$API/v1/sandbox/signup" -H 'content-type: application/json' \
    -H "idempotency-key: samples-$1-$(date +%s)-$$" -d "{\"email\":\"samples-$1@example.test\"}" |
    node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).apiKey.secret)'
}

failed=0
for sample in curl ts py; do
  start=$(date +%s)
  if WEAVEOS_API_URL="$API" WEAVEOS_API_KEY="$(key "$sample")" \
    pnpm -s --filter @certa/samples "quickstart:$sample" >"$LOGS/sample-$sample.log" 2>&1; then
    echo "ok    quickstart:$sample ($(( $(date +%s) - start )) s)"
  else
    echo "FAIL  quickstart:$sample"; tail -20 "$LOGS/sample-$sample.log"; failed=1
  fi
done
[ "$failed" = 0 ] || { for s in api indexer keeper; do echo "-- $s"; tail -15 "$LOGS/$s.log"; done; exit 1; }
