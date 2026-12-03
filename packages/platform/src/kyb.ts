/**
 * Business verification (decision P5). The API starts a check with the KYB provider; the keeper
 * polls it. When the provider approves, the customer's wallets are approved on LockManager
 * (`setKyb`, COMPLIANCE role) and only then is the customer marked approved and
 * `customer.kyb_updated` sent, so the API never offers a lock the chain would refuse.
 */
import type { Db, Principal } from "./auth.js";
import { audit, emit } from "./events.js";
import type { Mode } from "./keys.js";
import { safeError } from "./safe-error.js";

/** The slice of the KYB adapter used here (structurally the @certa/adapters KybProvider). */
export interface KybChecks {
  startCheck(input: {
    customerId: string;
    company: string;
    country: string;
  }): Promise<{ caseId: string; status: string }>;
  getCase(caseId: string): Promise<{ status: string }>;
}

export type KybStatus = "not_started" | "pending" | "approved" | "rejected";

/** The provider's word for a case, in ours. */
export const kybStatusOf = (provider: string): "pending" | "approved" | "rejected" =>
  provider === "approved" ? "approved" : provider === "rejected" ? "rejected" : "pending";

export type CustomerRow = {
  id: string;
  organisationId: string;
  mode: string;
  externalId: string | null;
  name: string;
  country: string;
  wallets: string[];
  managedWallet: string | null;
  kybStatus: string;
  createdAt: Date;
};

/** The public Customer object: the API's answer and the data of `customer.kyb_updated`. */
export const customerView = (c: CustomerRow) => ({
  id: c.id,
  mode: c.mode,
  externalId: c.externalId,
  name: c.name,
  country: c.country,
  wallets: c.wallets,
  managedWallet: c.managedWallet,
  kybStatus: c.kybStatus,
  createdAt: c.createdAt.toISOString(),
});

/** Every address LockManager must approve for this customer. */
export const kybAddresses = (c: Pick<CustomerRow, "wallets" | "managedWallet">) => [
  ...c.wallets,
  ...(c.managedWallet ? [c.managedWallet] : []),
];

/**
 * Start a check for the customer, or return where it stands. Never restarts a decided check:
 * a rejected customer needs a person to look at it. `by` is who asked (the API's principal, so
 * the audit log names the key, member or admin acting on behalf); the customer by default.
 */
export async function startKyb(
  db: Db,
  checks: KybChecks,
  customer: CustomerRow,
  input: { company: string; country: string },
  now: Date,
  by: Principal | { actor: string } = { actor: `customer:${customer.id}` },
): Promise<{ status: KybStatus; updatedAt: Date }> {
  if (customer.kybStatus !== "not_started") {
    const last = await db.kybCase.findFirst({
      where: { customerId: customer.id },
      orderBy: { createdAt: "desc" },
    });
    return { status: customer.kybStatus as KybStatus, updatedAt: last?.updatedAt ?? now };
  }
  const c = await checks.startCheck({ customerId: customer.id, ...input });
  await db.kybCase.create({
    data: {
      customerId: customer.id,
      providerCaseId: c.caseId,
      status: "pending",
      company: input.company,
      country: input.country,
      createdAt: now,
    },
  });
  await db.customer.update({ where: { id: customer.id }, data: { kybStatus: "pending" } });
  await audit(db, by, "kyb.started", `customer:${customer.id}`, {
    after: { company: input.company, country: input.country, case: c.caseId },
  });
  return { status: "pending", updatedAt: now };
}

export interface KybSyncDeps {
  db: Db & { $transaction: <T>(fn: (tx: Db) => Promise<T>) => Promise<T> };
  checks: KybChecks;
  /** Approve the addresses on LockManager (setKyb). Must be idempotent; returns the tx hash. */
  approveOnChain(addresses: string[]): Promise<string>;
  now: () => Date;
  /** Where a case that failed this pass is reported (the keeper's logger). */
  log?: { warn(detail: object, message: string): void };
}

export interface KybSyncResult {
  decided: number;
  onchain: number;
  /** Cases that failed this pass (provider or chain error); the next pass retries them. */
  failed: string[];
}

/**
 * One pass of the keeper's KYB job: poll pending cases, then put approved ones on-chain.
 * Restart-safe: a case is marked on-chain only after setKyb succeeded, and setKyb is
 * idempotent, so a crash in between repeats the call harmlessly. A case that fails (the
 * provider or the chain throws) is reported and skipped, so it never holds up the cases after it.
 */
export async function syncKyb(d: KybSyncDeps): Promise<KybSyncResult> {
  let decided = 0;
  let onchain = 0;
  const failed: string[] = [];
  const attempt = async (caseId: string, step: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      failed.push(caseId);
      d.log?.warn(
        { caseId, step, error: safeError(e).message },
        "KYB case failed; retrying next pass",
      );
    }
  };
  const pending = await d.db.kybCase.findMany({ where: { status: "pending" }, take: 100 });
  for (const k of pending) {
    await attempt(k.id, "poll", async () => {
      const status = kybStatusOf((await d.checks.getCase(k.providerCaseId)).status);
      if (status === "pending") return;
      const now = d.now();
      await d.db.$transaction(async (tx) => {
        const n = await tx.kybCase.updateMany({
          where: { id: k.id, status: "pending" },
          data: { status },
        });
        if (n.count === 0) return; // another keeper got there first
        decided++;
        if (status === "rejected") {
          const c = await tx.customer.update({
            where: { id: k.customerId },
            data: { kybStatus: "rejected" },
          });
          await audit(tx, { actor: "keeper" }, "kyb.rejected", `customer:${c.id}`);
          await emit(
            tx,
            {
              organisationId: c.organisationId,
              mode: c.mode as Mode,
              type: "customer.kyb_updated",
              data: customerView(c),
            },
            now,
          );
        }
      });
    });
  }

  const approved = await d.db.kybCase.findMany({
    where: { status: "approved", onchainAt: null },
    take: 100,
  });
  for (const k of approved) {
    await attempt(k.id, "approve", async () => {
      const customer = await d.db.customer.findUniqueOrThrow({ where: { id: k.customerId } });
      const tx = await d.approveOnChain(kybAddresses(customer));
      const now = d.now();
      await d.db.$transaction(async (db) => {
        const n = await db.kybCase.updateMany({
          where: { id: k.id, onchainAt: null },
          data: { onchainAt: now },
        });
        if (n.count === 0) return;
        onchain++;
        const c = await db.customer.update({
          where: { id: customer.id },
          data: { kybStatus: "approved" },
        });
        await audit(db, { actor: "keeper" }, "kyb.approved", `customer:${c.id}`, {
          after: { addresses: kybAddresses(c), tx },
        });
        await emit(
          db,
          {
            organisationId: c.organisationId,
            mode: c.mode as Mode,
            type: "customer.kyb_updated",
            data: customerView(c),
          },
          now,
        );
      });
    });
  }
  return { decided, onchain, failed };
}
