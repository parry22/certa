"""Independent reference for the WeaveOS pricing formula: the worked examples.

Exact decimal arithmetic (60 significant digits), rounding only where the money is fixed:
the rate to 18 decimals and amounts to 6-decimal minor units, always against the customer.
Writes examples.csv, the spreadsheet the TypeScript engine must reproduce.
Run: python3 -I make_examples.py
"""
import csv
from decimal import Decimal as D, getcontext, ROUND_FLOOR, ROUND_CEILING

getcontext().prec = 60
YEAR = D(365 * 24 * 3600)
BP = D("0.0001")

# Approved defaults (2026-12-02): SOFR 4.03%, €STR 2.445%, 2 bps venue fee, 10 bps slippage at
# full depth, no funding (signed per case), k = 0.1, fee 30 bps, deposit 5%.
BASE = dict(r_usd=D("0.0403"), r_eur=D("0.02445"), venue_bps=D(2), slip_bps=D(10),
            funding_bps_yr=D(0), k=D("0.1"), fee_bps=D(30), deposit_bps=D(500))

H, DAY = 3600, 86400
CASES = [
    # name, side, notional USDC, tenor seconds, spot EURC/USDC, vol, depth USDC, net exposure USDC, markup %, overrides
    ("1h intraday sell", "sell_base", "10000", 1 * H, "0.916842", "0.07", "2000000", "0", "0", {}),
    ("24h weekend sell", "sell_base", "25000", 24 * H, "0.916842", "0.07", "2000000", "0", "0", {}),
    ("72h Fri-Mon sell", "sell_base", "48000", 72 * H, "0.916842", "0.07", "2000000", "0", "0", {}),
    ("72h buy, reduces net", "buy_base", "20000", 72 * H, "0.916842", "0.07", "2000000", "150000", "0", {}),
    ("7d sell", "sell_base", "8500", 7 * DAY, "0.916842", "0.07", "2000000", "0", "0", {}),
    ("30d sell (calculator default)", "sell_base", "10000", 30 * DAY, "0.916842", "0.07", "2000000", "0", "0", {}),
    ("30d buy", "buy_base", "10000", 30 * DAY, "0.916842", "0.07", "2000000", "0", "0", {}),
    ("30d sell, adds to long net", "sell_base", "40000", 30 * DAY, "0.916842", "0.07", "2000000", "500000", "0", {}),
    ("30d sell, reduces short net", "sell_base", "40000", 30 * DAY, "0.916842", "0.07", "2000000", "-500000", "0", {}),
    ("60d sell", "sell_base", "50000", 60 * DAY, "0.916842", "0.07", "2000000", "0", "0", {}),
    ("60d buy, high vol", "buy_base", "30000", 60 * DAY, "0.916842", "0.15", "2000000", "0", "0", {}),
    ("90d sell, thin depth", "sell_base", "50000", 90 * DAY, "0.916842", "0.07", "100000", "0", "0", {}),
    ("180d sell", "sell_base", "12345.67", 180 * DAY, "0.9105", "0.08", "2000000", "0", "0", {}),
    ("365d sell", "sell_base", "50000", 365 * DAY, "0.9105", "0.08", "2000000", "0", "0", {}),
    ("365d buy", "buy_base", "50000", 365 * DAY, "0.9105", "0.08", "2000000", "0", "0", {}),
    ("720d sell, funding cost", "sell_base", "50000", 720 * DAY, "0.9105", "0.08", "2000000", "0", "0", {"funding_bps_yr": D(15)}),
    ("30d sell, partner markup 0.5%", "sell_base", "50000", 30 * DAY, "0.916842", "0.07", "2000000", "0", "0.5", {}),
    ("30d buy, markup 0.125%", "buy_base", "7777.77", 30 * DAY, "0.916842", "0.07", "2000000", "0", "0.125", {}),
    ("7d sell, max markup 5%, tier fee 20 bps", "sell_base", "1000", 7 * DAY, "0.916842", "0.07", "2000000", "0", "5", {"fee_bps": D(20)}),
    ("1h buy, tiny notional, 10% deposit", "buy_base", "1", 1 * H, "0.916842", "0.05", "2000000", "0", "0", {"deposit_bps": D(1000)}),
    # Amounts at the on-chain caps: rounding up would exceed LockManager's floor bound.
    ("30d sell, markup 5% at the cap", "sell_base", "1.1", 30 * DAY, "0.916842", "0.07", "2000000", "0", "5", {}),
    ("7d sell, fee 1% and deposit 10% at the caps", "sell_base", "1.000001", 7 * DAY, "0.916842", "0.07", "2000000", "0", "0", {"fee_bps": D(100), "deposit_bps": D(1000)}),
    # Venue funding about the forward points (the hedge pays 150 bps a year; a buy_base hedge earns it).
    ("30d sell - hedge pays funding", "sell_base", "10000", 30 * DAY, "0.916842", "0.07", "2000000", "0", "0", {"funding_bps_yr": D(150)}),
    ("30d buy - hedge earns funding", "buy_base", "10000", 30 * DAY, "0.916842", "0.07", "2000000", "0", "0", {"funding_bps_yr": D(-150)}),
]
# LockManager caps as deployed (maxFeeBps, maxDepositBps, maxMarkupBps).
CAP_FEE, CAP_DEPOSIT, CAP_MARKUP = D(100), D(1000), D(500)

def q(x, places, mode):
    return x.quantize(D(1).scaleb(-places), rounding=mode)

rows = []
for name, side, notional, tenor, spot, vol, depth, net, markup, ov in CASES:
    p = {**BASE, **ov}
    n, S, sig, dep, net_d, mk = D(notional), D(spot), D(vol), D(depth), D(net), D(markup)
    t = D(tenor) / YEAR
    F = S * (1 + p["r_eur"] * t) / (1 + p["r_usd"] * t)
    slip = p["slip_bps"] * BP * n / dep
    # The perp hedge locks spot carried at its funding (signed: positive, it pays), and pays the
    # venue fee twice (open, close); the rate is priced off what it locks.
    carried = p["funding_bps_yr"] * BP * t
    H = S / (1 + carried) if side == "sell_base" else S / (1 - carried)
    costs = 2 * p["venue_bps"] * BP + slip
    after = net_d + (n if side == "sell_base" else -n)
    reduces = abs(after) < abs(net_d)
    buf = p["k"] * sig * t.sqrt() * (D("0.5") if reduces else 1)
    adj = costs + buf
    if side == "sell_base":
        rate = q(H * (1 - adj), 18, ROUND_FLOOR)
        quote_leg = q(n * rate, 6, ROUND_FLOOR)
        deliver, receive = n, quote_leg
    else:
        rate = q(H * (1 + adj), 18, ROUND_CEILING)
        quote_leg = q(n * rate, 6, ROUND_CEILING)
        deliver, receive = quote_leg, n
    # The hedge cost as reported: how far the rate is from F, beyond the buffer.
    hedge = ((F - rate) if side == "sell_base" else (rate - F)) / F - buf
    # Rounded up to the minor unit, then clamped to the on-chain cap (a floor).
    cap = lambda bps: q(n * bps / 10000, 6, ROUND_FLOOR)
    fee = min(q(n * p["fee_bps"] / 10000, 6, ROUND_CEILING), cap(CAP_FEE))
    deposit = min(q(n * p["deposit_bps"] / 10000, 6, ROUND_CEILING), cap(CAP_DEPOSIT))
    markup_amt = min(q(n * mk / 100, 6, ROUND_CEILING), cap(CAP_MARKUP))
    rows.append({
        "name": name.replace(", ", " - "), "side": side, "notional_usdc": notional, "tenor_seconds": tenor,
        "spot": spot, "volatility": vol, "depth_usdc": depth, "net_exposure_usdc": net,
        "markup_percent": markup, "fee_bps": p["fee_bps"], "deposit_bps": p["deposit_bps"],
        "funding_bps_per_year": p["funding_bps_yr"],
        "t_years": f"{t:.12f}", "forward": f"{F:.12f}",
        "hedge_bps": f"{hedge / BP:.6f}", "buffer_bps": f"{buf / BP:.6f}",
        "reduces_exposure": reduces,
        "rate": f"{rate}", "deliver": f"{deliver:f}", "receive": f"{receive:f}",
        "fee": f"{fee:f}", "deposit": f"{deposit:f}", "markup": f"{markup_amt:f}",
    })

with open("examples.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
    w.writeheader()
    w.writerows(rows)
print(f"wrote {len(rows)} examples")
