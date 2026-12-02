#!/bin/sh
# One end-to-end lock on a live chain. Usage:
#   e2e.sh create            sign a quote, create the lock (prints lockId and maturity)
#   e2e.sh settle <lockId>   after maturity: deliver, receive exactly the locked amount
#   e2e.sh hedge             v1.2: draw hedge margin through HedgeVault and return it
# NETWORK=arc_testnet (default) or local.
set -eu
cd "$(dirname "$0")/.."
[ -f ../.env ] && set -a && . ../.env && set +a
NETWORK="${NETWORK:-arc_testnet}"
: "${ARC_TESTNET_RPC_URL:=https://rpc.testnet.arc.io}"
export ARC_TESTNET_RPC_URL
case "${1:-}" in
  create) SIG="create()" ; shift ;;
  settle) SIG="settle(uint256)" ; shift ;;
  hedge) SIG="hedge()" ; shift ;;
  *) echo "usage: e2e.sh create | settle <lockId> | hedge" >&2; exit 2 ;;
esac
# Arc drops transactions with maxFeePerGas under 20 gwei.
arc-forge script script/E2ELock.s.sol --sig "$SIG" "$@" \
  --rpc-url "$NETWORK" --broadcast --with-gas-price 40gwei --priority-gas-price 1gwei
