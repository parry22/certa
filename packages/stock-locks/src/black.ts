/**
 * Black's model on a forward, for the zero-cost collar. Prices are per unit of the
 * underlying, undiscounted (the discount factor cancels when matching a call against a put).
 */

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 erf, error below 1.5e-7). */
export function normCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

function d1d2(forward: number, strike: number, vol: number, years: number): [number, number] {
  const s = vol * Math.sqrt(years);
  const d1 = (Math.log(forward / strike) + 0.5 * s * s) / s;
  return [d1, d1 - s];
}

export function blackCall(forward: number, strike: number, vol: number, years: number): number {
  const [d1, d2] = d1d2(forward, strike, vol, years);
  return forward * normCdf(d1) - strike * normCdf(d2);
}

export function blackPut(forward: number, strike: number, vol: number, years: number): number {
  const [d1, d2] = d1d2(forward, strike, vol, years);
  return strike * normCdf(-d2) - forward * normCdf(-d1);
}

/** Solve f(x) = target for a monotonic f on [lo, hi] by bisection. */
export function solve(
  f: (x: number) => number,
  target: number,
  lo: number,
  hi: number,
  iterations = 100,
): number {
  const increasing = f(hi) > f(lo);
  for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > target === increasing) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}
