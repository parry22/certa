#!/bin/sh
# Deploy to Arc testnet and verify on Blockscout.
# Usage: deploy-testnet.sh [script file]  (default: script/DeployCerta.s.sol)
# Needs DEPLOYER_PRIVATE_KEY (a throwaway testnet key funded at faucet.circle.com).
set -eu
cd "$(dirname "$0")/.."
[ -f ../.env ] && set -a && . ../.env && set +a
: "${DEPLOYER_PRIVATE_KEY:?Set DEPLOYER_PRIVATE_KEY in .env (testnet-only key)}"
: "${ARC_TESTNET_RPC_URL:=https://rpc.testnet.arc.io}"
export ARC_TESTNET_RPC_URL
# Arc drops transactions with maxFeePerGas under 20 gwei. Base fee was 20 gwei on
# 2026-12-01; a 40 gwei cap leaves headroom (only base fee + tip is actually paid).
# The deploy script reads DEPLOYER_PRIVATE_KEY from the environment itself, so the key
# never appears on a command line (where `ps` could show it).
SCRIPT="${1:-script/DeployCerta.s.sol}"
arc-forge script "$SCRIPT" \
  --rpc-url arc_testnet \
  --broadcast \
  --with-gas-price 40gwei \
  --priority-gas-price 1gwei \
  --verify --verifier blockscout --verifier-url https://explorer.testnet.arc.io/api/
node ../scripts/sync-deployments.mjs
