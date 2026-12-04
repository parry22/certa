#!/bin/sh
# The auto-hedging metric (scripts/metrics/hedge-rules.ts) on a fresh local sandbox stack: the
# sandbox contracts on the local Arc chain, a database of its own, and the API, indexer and
# keeper, the keeper passing over hedge rules every 3 seconds.
#
# Needs: Postgres and Redis (`docker compose up -d`), Arc Foundry, and a local Arc chain on
# :8545 (`pnpm --filter @certa/contracts dev`), or at HEDGE_PROOF_RPC_URL (a local chain only). DATABASE_URL and REDIS_URL come from .env or the
# environment; DATABASE_URL's user must be able to create databases. Local chain only: it
# signs with anvil's well-known account 0. Takes about five minutes.
set -eu
cd "$(dirname "$0")/../.."
[ -f .env ] && set -a && . ./.env && set +a

RPC="${HEDGE_PROOF_RPC_URL:-http://127.0.0.1:8545}"
ANVIL_KEY_0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
USDC=0x3600000000000000000000000000000000000000
NAME="${HEDGE_PROOF_DB:-certa_hedge_proof}"
DB="${DATABASE_URL%/*}/$NAME"
LOGS="${HEDGE_PROOF_LOGS:-$(mktemp -d)}"
mkdir -p "$LOGS"
PORT="${HEDGE_PROOF_API_PORT:-4200}"
API="http://127.0.0.1:$PORT"
PIDS=""
cleanup() { for p in $PIDS; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT INT TERM

echo "== Sandbox contracts"
START_BLOCK=$(arc-cast block-number --rpc-url "$RPC")
# Deploy with anvil account 0, as the services sign with it locally (never a testnet key).
[ "$(arc-cast chain-id --rpc-url "$RPC")" = 31337 ] || { echo "Not the local chain"; exit 1; }
(cd contracts && unset DEPLOYER_PRIVATE_KEY && arc-forge script script/DeploySandbox.s.sol \
  --rpc-url "$RPC" --broadcast --with-gas-price 40gwei --priority-gas-price 1gwei >"$LOGS/deploy.log" 2>&1)
POOL=$(node -p "require('./contracts/deployments/31337-sandbox.json').CertaPool")
send() { arc-cast send --rpc-url "$RPC" --private-key "$ANVIL_KEY_0" --gas-price 40gwei --priority-gas-price 1gwei "$@" >/dev/null; }
ME=$(arc-cast wallet address --private-key "$ANVIL_KEY_0")
# Test USDC for the pool seed and the faucet (Arc's USDC is the gas token). Local chain only.
arc-cast rpc --rpc-url "$RPC" anvil_setBalance "$ME" "$(arc-cast to-hex 1000000000000000000000000)" >/dev/null
send "$USDC" 'approve(address,uint256)' "$POOL" 10000000000
send "$POOL" 'deposit(uint256,address)' 10000000000 "$ME"

echo "== Database (fresh): $NAME"
admin_sql() {
  echo "$1" | (cd packages/db && MIGRATE_DATABASE_URL="${DATABASE_URL%/*}/postgres" \
    node_modules/.bin/prisma db execute --stdin >/dev/null)
}
admin_sql "DROP DATABASE IF EXISTS \"$NAME\" WITH (FORCE)"
admin_sql "CREATE DATABASE \"$NAME\""
(cd packages/db && MIGRATE_DATABASE_URL="$DB" node_modules/.bin/prisma migrate deploy >"$LOGS/migrate.log")

echo "== Services (logs in $LOGS)"
export DATABASE_URL="$DB" REDIS_URL="${HEDGE_PROOF_REDIS_URL:-${REDIS_URL%/}/3}" CERTA_DEPLOYMENT=sandbox
export CERTA_RPC_URL="$RPC"
export CERTA_MOCK_KYB_DELAY_SECONDS=5 KEEPER_KYB_INTERVAL_S=3 KEEPER_HEDGE_RULES_INTERVAL_S=3
for s in api indexer keeper; do
  (cd "services/$s" && PORT="$PORT" HEALTH_PORT=0 INDEXER_START_BLOCK="$START_BLOCK" \
    exec npx tsx src/index.ts >"$LOGS/$s.log" 2>&1) &
  PIDS="$PIDS $!"
done
i=0
until curl -sf "$API/health" >/dev/null; do
  i=$((i + 1)); [ "$i" -gt 60 ] && { echo "API did not start"; tail -20 "$LOGS/api.log"; exit 1; }
  sleep 1
done

KEY=$(curl -sf -X POST "$API/v1/sandbox/signup" -H 'content-type: application/json' \
  -H "idempotency-key: hedge-proof-$(date +%s)-$$" -d '{"email":"hedge-proof@example.test"}' |
  node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).apiKey.secret)')

echo "== Proof"
# The metric's result file goes with the logs, not into docs/metrics/results.
if CERTA_API_URL="$API" CERTA_API_KEY="$KEY" METRICS_OUT_DIR="$LOGS/results" \
  npx tsx scripts/metrics/hedge-rules.ts; then
  echo "ok    auto-hedging metric"
else
  echo "FAIL  auto-hedging metric"
  for s in api indexer keeper; do echo "-- $s"; tail -20 "$LOGS/$s.log"; done
  exit 1
fi
