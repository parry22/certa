#!/bin/sh
# The sandbox contract (time travel) must never reach a production deployment: only the
# sandbox deploy scripts (FX and Stock Locks) and their tests may name it (Phase 5,
# decision X7).
set -eu
cd "$(dirname "$0")/.."
bad=$(grep -rl "SandboxLockManager" src script | grep -v -e '^src/sandbox/' -e '^script/DeploySandbox.s.sol$' -e '^script/DeployStocksSandbox.s.sol$' || true)
if [ -n "$bad" ]; then
  echo "SandboxLockManager is referenced outside the sandbox: $bad" >&2
  exit 1
fi
echo "sandbox isolation ok"
