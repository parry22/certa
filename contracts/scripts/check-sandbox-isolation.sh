#!/bin/sh
# The sandbox contracts (time travel) must never reach a production deployment: only the
# sandbox deploy scripts (FX and Stock Locks) and their tests may name it (Phase 5,
# decision X7).
set -eu
cd "$(dirname "$0")/.."
bad=$(grep -rlE "Sandbox(Stock)?LockManager" src script | grep -v -e '^src/sandbox/' -e '^script/DeploySandbox.s.sol$' -e '^script/DeployStockLocksSandbox.s.sol$' || true)
if [ -n "$bad" ]; then
  echo "A sandbox lock manager is referenced outside the sandbox: $bad" >&2
  exit 1
fi
echo "sandbox isolation ok"
