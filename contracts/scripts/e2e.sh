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
# The local chain is deployed with anvil's account 0 (`pnpm contracts:deploy:local` does not
# read .env), so a local run must not sign with the testnet key from .env. Set
# LOCAL_DEPLOYER_PRIVATE_KEY to use another local key.
if [ "$NETWORK" = "local" ]; then
  if [ -n "${LOCAL_DEPLOYER_PRIVATE_KEY:-}" ]; then
    DEPLOYER_PRIVATE_KEY="$LOCAL_DEPLOYER_PRIVATE_KEY"
    export DEPLOYER_PRIVATE_KEY
  else
    unset DEPLOYER_PRIVATE_KEY
  fi
  # The fork's anvil accounts hold no EURC: give the local deployer 1,000 testnet EURC
  # (Circle FiatToken keeps balances in mapping slot 9). Local chain only.
  ME=$(arc-cast wallet address --private-key "${DEPLOYER_PRIVATE_KEY:-0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80}")
  SLOT=$(arc-cast index address "$ME" 9)
  arc-cast rpc --rpc-url http://127.0.0.1:8545 anvil_setStorageAt \
    0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a "$SLOT" \
    "$(arc-cast to-uint256 1000000000)" >/dev/null
  # Anvil keeps any time jump from earlier runs (evm_increaseTime survives evm_revert), so the
  # next block can be far ahead of the latest one. Mine one first: the script then quotes
  # against the chain's current time and the quote has not expired when it lands.
  arc-cast rpc --rpc-url http://127.0.0.1:8545 evm_mine >/dev/null
fi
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
