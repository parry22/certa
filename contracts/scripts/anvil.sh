#!/bin/sh
# Local Arc chain for development (Arc Foundry's arc-anvil, so Arc rules apply).
# Forks Arc testnet by default so USDC/EURC exist at their real addresses; set
# ARC_FORK=0 to run a blank offline Arc chain instead.
set -eu
RPC="${ARC_TESTNET_RPC_URL:-https://rpc.testnet.arc.io}"
if [ "${ARC_FORK:-1}" = "1" ]; then
  exec arc-anvil --network arc --chain-id 31337 --port 8545 --fork-url "$RPC" --silent
else
  exec arc-anvil --network arc --chain-id 31337 --port 8545 --silent
fi
