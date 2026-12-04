import type { ReactNode } from "react";
import { productName } from "@certa/config";
import { money } from "@certa/money";
import { AppFooter, AppHeader, Badge, Money } from "@certa/ui";
import { addressUrl } from "../lib/network";
import {
  PRICE_DECIMALS,
  SHARE_DECIMALS,
  formatBps,
  formatDuration,
  formatFixed,
  freeAssets,
  sharePrice,
  utilisationBps,
} from "../lib/pool-math";
import { readPool, type PoolSnapshot } from "../lib/read-pool";
import { loadPoolNetwork, serverRpcUrl } from "../lib/server-network";
import { siteUrl } from "../lib/urls";
import { WaitlistForm } from "./waitlist-form";
import { PoolWallet } from "./wallet";

// Pool figures are read from the chain and refreshed at most every 30 seconds.
export const revalidate = 30;

const usdc = (minor: bigint) => money(minor, "USDC");

export default async function Home() {
  const name = productName();
  // Null on a hosted build without NEXT_PUBLIC_CERTA_WEB_URL: website links are left out.
  const webUrl = siteUrl();
  const loaded = loadPoolNetwork();
  const read = loaded.ok
    ? await readPool(loaded.network, serverRpcUrl(loaded.network))
    : ({ status: "unavailable", reason: loaded.reason } as const);
  const network = loaded.ok ? loaded.network : null;
  if (read.status === "unavailable") console.warn(`[pool] chain read failed: ${read.reason}`);
  const approvedPerLock = loaded.ok ? BigInt(loaded.config.risk.maxPerLockUsdcMinor) : null;
  const poolLink = network?.pool ? addressUrl(network, network.pool) : null;

  return (
    <>
      <AppHeader
        name={name}
        app="Pool"
        {...(webUrl ? { homeHref: webUrl } : {})}
        actions={
          <a href="#waitlist" className="fyn-pill-light h-9 px-4 text-[13px]">
            <span>Mainnet waitlist</span>
            <span className="fyn-chevron" aria-hidden="true">
              ›
            </span>
          </a>
        }
      />
      <main className="fyn-wrap py-14 sm:py-20">
        <section className="fyn-enter-1 max-w-2xl">
          <div className="flex flex-wrap items-center gap-3">
            <span className="eyebrow">Liquidity pool</span>
            <Badge tone="accent">{network?.chainName ?? "Arc Testnet"}</Badge>
          </div>
          <h1 className="fyn-h1 mt-5 text-ink">
            Returns from FX locks,
            <span className="block text-ink-muted">not crypto prices.</span>
          </h1>
          <p className="mt-6 text-[15px] leading-relaxed text-ink-muted">
            Deposit USDC to underwrite rate locks. Each lock reserves part of the pool&apos;s
            capital and pays a fee in USDC; the pool&apos;s share of that fee raises the price of
            every share. Withdrawals are requested, then claimed after a notice period.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href="#wallet" className="fyn-pill-light">
              <span>Deposit on testnet</span>
              <span className="fyn-chevron" aria-hidden="true">
                ›
              </span>
            </a>
            {webUrl ? (
              <a href={`${webUrl}/legal#risk`} className="fyn-pill-dark">
                Read the risks
              </a>
            ) : null}
          </div>
        </section>

        <section className="fyn-enter-2 mt-14 sm:mt-20" aria-labelledby="pool-figures">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="pool-figures" className="fyn-h2 text-ink">
              The pool now
            </h2>
            {read.status === "ok" ? (
              <p className="font-mono-ui text-[12px] text-ink-dim">
                Block {read.snapshot.blockNumber.toString()} ·{" "}
                {poolLink ? (
                  <a href={poolLink} target="_blank" rel="noreferrer" className="hover:text-ink">
                    contract ↗
                  </a>
                ) : (
                  "on-chain"
                )}
              </p>
            ) : null}
          </div>
          {read.status === "ok" ? (
            <PoolFigures s={read.snapshot} approvedPerLock={approvedPerLock} />
          ) : (
            <div role="status" className="fyn-card rounded-card mt-6 p-6">
              <p className="text-[15px] text-ink">
                {read.status === "not-deployed"
                  ? "The pool is not deployed on this network yet."
                  : "Chain unavailable"}
              </p>
              <p className="mt-2 text-[14px] text-ink-muted">
                {read.status === "not-deployed"
                  ? "No CertaPool address is configured for it."
                  : "We could not read the pool from the chain just now. Figures will reappear when the RPC answers; this page retries every 30 seconds."}
              </p>
            </div>
          )}
        </section>

        <section id="wallet" className="mt-14 scroll-mt-24 sm:mt-20" aria-labelledby="wallet-title">
          <h2 id="wallet-title" className="fyn-h2 text-ink">
            Deposit and withdraw
          </h2>
          <p className="mt-3 max-w-2xl text-[14px] leading-relaxed text-ink-muted">
            CertaPool has no depositor allowlist: any wallet can deposit testnet USDC. Get some from{" "}
            <a
              href="https://faucet.circle.com"
              target="_blank"
              rel="noreferrer"
              className="fyn-link-underline"
            >
              Circle&apos;s faucet
            </a>
            . Testnet USDC has no value.
          </p>
          <div className="mt-6">
            {network?.pool ? (
              <PoolWallet network={network} pool={network.pool} />
            ) : (
              <p className="text-[14px] text-ink-muted">
                The pool is not available on this network.
              </p>
            )}
          </div>
        </section>

        <section className="mt-14 border-t border-line pt-12 sm:mt-20">
          <span className="eyebrow">How it works</span>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {[
              {
                title: "Lock fees",
                body: "Each lock pays a fee in USDC when it is created. FeeRouter sends the pool its share, which raises the share price for every depositor.",
              },
              {
                title: "Capital reserved per lock",
                body: "Before a lock is created, RiskManager checks its limits and the pool reserves part of the notional. Reserved capital cannot be withdrawn while the lock is open.",
              },
              {
                title: "Withdrawal notice",
                body: "Request a withdrawal, wait out the notice period, then claim. A claim pays the lower of your shares' value at request and at claim, within the utilisation cap.",
              },
            ].map((s) => (
              <div key={s.title} className="fyn-card rounded-card p-6">
                <h3 className="text-[17px] font-medium text-ink">{s.title}</h3>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">{s.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section
          id="waitlist"
          className="mt-14 grid scroll-mt-24 gap-8 border-t border-line pt-12 sm:mt-20 lg:grid-cols-12"
        >
          <div className="lg:col-span-5">
            <h2 className="fyn-h2 text-ink">Mainnet waitlist</h2>
            <p className="mt-3 text-[14px] leading-relaxed text-ink-muted">
              The pool runs on Arc testnet only. Leave your email to hear when it opens on mainnet.
              Joining the waitlist commits you to nothing.
            </p>
          </div>
          <div className="lg:col-span-7">
            <WaitlistForm />
          </div>
        </section>
      </main>
      <AppFooter
        name={name}
        note="Arc testnet only. Not an offer to invest."
        links={
          webUrl
            ? [
                { label: "Website", href: webUrl },
                { label: "Risks", href: `${webUrl}/legal#risk` },
                { label: "Legal", href: `${webUrl}/legal` },
              ]
            : []
        }
      />
    </>
  );
}

function PoolFigures({ s, approvedPerLock }: { s: PoolSnapshot; approvedPerLock: bigint | null }) {
  const totals = { totalAssets: s.totalAssets, totalSupply: s.totalSupply };
  const util = utilisationBps(s.reservedAssets, s.totalAssets);
  const cap = s.risk?.maxUtilisationBps ?? null;
  // Bar widths in whole percent of the track; display figures stay exact.
  const pct = (bps: bigint) => `${(bps > 10_000n ? 10_000n : bps) / 100n}%`;

  return (
    <div className="mt-6 grid gap-4 lg:grid-cols-12">
      <div className="fyn-card rounded-card p-5 sm:p-6 lg:col-span-7">
        <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
          <Row label="Total assets">
            <Money value={usdc(s.totalAssets)} />
          </Row>
          <Row label="Total shares">
            <span className="tabular">{formatFixed(s.totalSupply, SHARE_DECIMALS, 6)} cpUSDC</span>
          </Row>
          <Row label="Share price">
            <span className="tabular">
              {formatFixed(sharePrice(totals), PRICE_DECIMALS, 6, 2)} USDC
            </span>
          </Row>
          <Row label="Reserved for open locks">
            <Money value={usdc(s.reservedAssets)} />
          </Row>
          <Row label="Free capital">
            <Money value={usdc(freeAssets(s.totalAssets, s.reservedAssets))} />
          </Row>
          <Row label="Claimable under the cap">
            {s.claimableUnderCap !== null ? (
              <Money value={usdc(s.claimableUnderCap)} />
            ) : (
              "Not readable"
            )}
          </Row>
          <Row label="Withdrawal notice">{formatDuration(s.withdrawalNotice)}</Row>
          <Row label="Lock fees paid to the pool">
            {s.fees ? (
              <span className="text-right">
                <Money value={usdc(s.fees.toPool)} />
                <span className="block text-[12px] text-ink-dim">
                  {s.fees.partial ? "at least, " : ""}
                  {s.fees.locks} {s.fees.locks === 1 ? "lock" : "locks"} since deployment ·{" "}
                  {formatFixed(s.fees.toPool, 6, 6)} USDC exact
                </span>
              </span>
            ) : (
              "Not readable now"
            )}
          </Row>
          {s.hedgeOutstanding !== null && s.hedgeOutstanding > 0n ? (
            <Row label="Out as hedge margin">
              <Money value={usdc(s.hedgeOutstanding)} />
            </Row>
          ) : null}
        </dl>

        <div className="mt-6">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-[13px] text-ink-muted">Utilisation</span>
            <span className="tabular text-[14px] text-ink">
              {formatBps(util)}
              {cap !== null ? <span className="text-ink-dim"> of {formatBps(cap)} max</span> : null}
            </span>
          </div>
          <div
            className="relative mt-2 h-2 overflow-hidden rounded-full bg-white/[0.06]"
            role="img"
            aria-label={`Utilisation ${formatBps(util)}${cap !== null ? `, cap ${formatBps(cap)}` : ""}`}
          >
            <div className="h-full rounded-full bg-white/80" style={{ width: pct(util) }} />
            {cap !== null ? (
              <div className="absolute inset-y-0 w-px bg-caution" style={{ left: pct(cap) }} />
            ) : null}
          </div>
        </div>
      </div>

      <div className="fyn-card rounded-card p-5 sm:p-6 lg:col-span-5">
        <div className="flex items-center justify-between gap-3">
          <span className="eyebrow">Risk limits</span>
          <Badge tone="accent">On-chain</Badge>
        </div>
        {s.risk ? (
          <>
            <dl className="mt-4 border-t border-line">
              <Row label="Largest single lock">
                <Money value={usdc(s.risk.maxPerLock)} />
              </Row>
              <Row label="Most per customer">
                <Money value={usdc(s.risk.maxPerCustomer)} />
              </Row>
              <Row label="Net exposure per pair">
                <Money value={usdc(s.risk.maxNetPerPair)} />
              </Row>
              <Row label="Utilisation cap">{formatBps(s.risk.maxUtilisationBps)}</Row>
              <Row label="Capital reserved per lock">
                {s.reserveBps !== null ? `${formatBps(s.reserveBps)} of notional` : "Not readable"}
              </Row>
              {s.poolShareBps !== null ? (
                <Row label="Pool's share of each lock fee">{formatBps(s.poolShareBps)}</Row>
              ) : null}
              <Row label="New locks">
                {s.risk.paused ? (
                  <Badge tone="caution">Paused</Badge>
                ) : (
                  <Badge tone="positive">Open</Badge>
                )}
              </Row>
            </dl>
            {approvedPerLock !== null && approvedPerLock !== s.risk.maxPerLock ? (
              <p className="mt-4 text-[12px] leading-relaxed text-caution">
                The approved limit per lock is <Money value={usdc(approvedPerLock)} />; this
                contract enforces the figure above until an admin updates it.
              </p>
            ) : null}
            <p className="mt-4 text-[12px] leading-relaxed text-ink-dim">
              Read from RiskManager, LockManager and FeeRouter at the block shown. A breach pauses
              new locks; existing locks always settle.
            </p>
          </>
        ) : (
          <p className="mt-4 text-[14px] text-ink-muted">RiskManager could not be read just now.</p>
        )}
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-3 last:border-0">
      <dt className="text-[14px] text-ink-muted">{label}</dt>
      <dd className="text-right text-[15px] text-ink">{children}</dd>
    </div>
  );
}
