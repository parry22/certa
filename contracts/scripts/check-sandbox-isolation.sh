#!/bin/sh
# The sandbox contract (time travel) must never reach a production deployment: only the
# sandbox deploy script and its tests may name it (Phase 5, decision X7).
set -eu
cd "$(dirname "$0")/.."
bad=$(grep -rl "SandboxLockManager" src script | grep -v -e '^src/sandbox/' -e '^script/DeploySandbox.s.sol$' || true)
if [ -n "$bad" ]; then
  echo "SandboxLockManager is referenced outside the sandbox: $bad" >&2
  exit 1
fi
# The same for window locks' time travel (2026-12-04).
bad=$(grep -rl "SandboxWindowLockManager" src script | grep -v -e '^src/sandbox/' -e '^script/DeploySandboxWindowLocks.s.sol$' || true)
if [ -n "$bad" ]; then
  echo "SandboxWindowLockManager is referenced outside the sandbox: $bad" >&2
  exit 1
fi
echo "sandbox isolation ok"
