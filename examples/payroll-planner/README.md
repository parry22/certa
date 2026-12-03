# Example: payroll planner

A company pays EUR salaries from USDC. For each pay date in `payroll.csv`, the planner gets a
guaranteed rate and prints the EURC it buys, the fee and the deposit; with `--lock` it locks
them all. Exact money throughout: integer minor units, no floats. MIT licence.

```bash
export CERTA_API_URL=http://localhost:4000
export CERTA_API_KEY=sk_test_…
pnpm --filter @certa/example-payroll-planner start            # quotes only
pnpm --filter @certa/example-payroll-planner start -- --lock  # and lock them
```

Locking takes the deposits and fees from the sandbox wallet: the faucet's 25 USDC covers the
sample file.
