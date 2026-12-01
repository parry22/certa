#!/bin/sh
# Local chain for development. Forks Arc testnet by default so USDC/EURC exist at
# their real addresses; set ARC_FORK=0 to run a blank offline chain instead.
set -eu
RPC="${ARC_TESTNET_RPC_URL:-https://rpc.testnet.arc.io}"
if [ "${ARC_FORK:-1}" = "1" ]; then
  exec anvil --chain-id 31337 --port 8545 --fork-url "$RPC" --silent
else
  exec anvil --chain-id 31337 --port 8545 --silent
fi
