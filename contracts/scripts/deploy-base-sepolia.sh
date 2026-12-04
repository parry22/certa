#!/bin/sh
# Deploy Certa Stock Locks to Base Sepolia (chain 84532) and verify on Blockscout.
# Usage: deploy-base-sepolia.sh [script file]  (default: script/DeployStockLocksSandbox.s.sol)
# Needs DEPLOYER_PRIVATE_KEY (testnet-only key with Base Sepolia ETH) in $ENV_DIR/.env, and
# OPERATOR (the demo's server address) in $ENV_DIR/.env.base-sepolia. ENV_DIR defaults to
# the repo root; from a git worktree, point it at the main checkout. OPERATOR_GAS_WEI, if set,
# is sent to the operator so it can mirror the NAV feeds, approve KYB and time travel.
# Keys are read by the deploy script from the environment, never passed on a command line.
set -eu
cd "$(dirname "$0")/.."
ENV_DIR="${ENV_DIR:-..}"
[ -f "$ENV_DIR/.env" ] && set -a && . "$ENV_DIR/.env" && set +a
[ -f "$ENV_DIR/.env.base-sepolia" ] && set -a && . "$ENV_DIR/.env.base-sepolia" && set +a
: "${DEPLOYER_PRIVATE_KEY:?Set DEPLOYER_PRIVATE_KEY in .env (testnet-only key)}"
: "${BASE_SEPOLIA_RPC_URL:=https://sepolia.base.org}"
export BASE_SEPOLIA_RPC_URL FOUNDRY_PROFILE=base
SCRIPT="${1:-script/DeployStockLocksSandbox.s.sol}"
arc-forge script "$SCRIPT" \
  --rpc-url base_sepolia \
  --broadcast \
  --slow \
  --verify --verifier blockscout --verifier-url https://base-sepolia.blockscout.com/api/
node ../scripts/sync-deployments.mjs
