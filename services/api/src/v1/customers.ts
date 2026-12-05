/**
 * End customers of a partner, and their business verification (decision P5).
 */
import { getAddress } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import type { WalletScreening } from "@certa/adapters";
import {
  audit,
  customerView,
  newCustomerToken,
  normaliseOrigin,
  startKyb,
  type KybChecks,
  type SecretBox,
} from "@certa/platform";
import { ApiError } from "./errors.js";
import { page, pageArgs, type PageQuery } from "./pagination.js";
import { customerOf } from "./quotes.js";
import type { V1Router } from "./router.js";

export interface CustomerDeps {
  env: string;
  kyb: KybChecks;
  screening: WalletScreening;
  secretBox: SecretBox;
}

type CustomerBody = {
  externalId?: string;
  name: string;
  country: string;
  wallets?: string[];
  managedWallet?: boolean;
};

/** Sandbox wallets that WeaveOS holds (P3) exist only where there is no real money. */
export const managedWalletsAllowed = (env: string) => env === "local" || env === "sandbox";

export function registerCustomers(r: V1Router, d: CustomerDeps): void {
  r.op<CustomerBody>("createCustomer", { kind: "principal", scope: "admin" }, async (c) => {
    const p = c.principal;
    const b = c.body;
    const wallets = (b.wallets ?? []).map((w) => getAddress(w));
    if (wallets.length === 0 && !b.managedWallet) {
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        "Give the customer at least one wallet, or managedWallet: true in the sandbox.",
        "wallets",
      );
    }
    if (new Set(wallets).size !== wallets.length) {
      throw new ApiError(400, "INVALID_REQUEST", "Each wallet once, please.", "wallets");
    }
    for (const [i, w] of wallets.entries()) {
      const s = await d.screening.screen(w);
      if (s.risk === "blocked" || s.risk === "high") {
        throw new ApiError(
          422,
          "WALLET_SCREENING_FAILED",
          `Wallet ${w} did not pass screening, so it cannot be added.`,
          `wallets[${i}]`,
        );
      }
    }
    let managedWallet: string | null = null;
    let managedKeyCipher: string | null = null;
    if (b.managedWallet) {
      if (!managedWalletsAllowed(d.env)) {
        throw new ApiError(
          422,
          "NOT_AVAILABLE_IN_MODE",
          "WeaveOS-held wallets are a sandbox feature (sk_test_ keys only).",
          "managedWallet",
        );
      }
      const key = generatePrivateKey();
      managedWallet = privateKeyToAddress(key);
      managedKeyCipher = d.secretBox.seal(key);
    }
    const row = await c.db.customer.create({
      data: {
        organisationId: p.organisationId,
        mode: p.mode,
        externalId: b.externalId ?? null,
        name: b.name.trim(),
        country: b.country,
        wallets,
        managedWallet,
        managedKeyCipher,
        createdAt: c.now,
      },
    });
    await audit(c.db, p, "customer.created", `customer:${row.id}`, {
      after: { name: row.name, country: row.country, wallets, managedWallet },
    });
    return { status: 201, body: customerView(row) };
  });

  r.op<unknown, Record<string, string>, PageQuery>(
    "listCustomers",
    { kind: "principal", scope: "read" },
    async (c) => {
      const p = c.principal;
      const scope = { organisationId: p.organisationId, mode: p.mode };
      const args = await pageArgs(c.query, (id) =>
        c.db.customer.findFirst({ where: { id, ...scope }, select: { id: true, createdAt: true } }),
      );
      const rows = await c.db.customer.findMany({
        ...args,
        where: { ...scope, ...args.where },
      });
      return { status: 200, body: page(rows, c.query, customerView) };
    },
  );

  r.op<unknown, { id: string }>("getCustomer", { kind: "principal", scope: "read" }, async (c) => ({
    status: 200,
    body: customerView(await customerOf(c.db, c.principal, c.params.id)),
  }));

  r.op<{ company: string; country: string }, { id: string }>(
    "startKyb",
    { kind: "principal", scope: "admin" },
    async (c) => {
      const customer = await customerOf(c.db, c.principal, c.params.id);
      const k = await startKyb(c.db, d.kyb, customer, c.body, c.now, c.principal);
      return {
        status: 200,
        body: { customerId: customer.id, status: k.status, updatedAt: k.updatedAt.toISOString() },
      };
    },
  );

  r.op<{ customerId: string; origin: string; ttlSeconds?: number }>(
    "createCustomerToken",
    { kind: "principal", scope: "lock" },
    async (c) => {
      const p = c.principal;
      // Stored in the spelling browsers send in `Origin`, so the check is a plain comparison.
      const origin = normaliseOrigin(c.body.origin);
      if (!origin) {
        throw new ApiError(
          400,
          "INVALID_REQUEST",
          "origin must be an http(s) origin such as https://app.example.com.",
          "origin",
        );
      }
      const customer = await customerOf(c.db, p, c.body.customerId);
      const t = newCustomerToken(p.mode);
      const expiresAt = new Date(c.now.getTime() + (c.body.ttlSeconds ?? 900) * 1000);
      const row = await c.db.customerToken.create({
        data: {
          organisationId: p.organisationId,
          mode: p.mode,
          customerId: customer.id,
          hash: t.hash,
          origin,
          createdBy: p.actor.id,
          expiresAt,
          createdAt: c.now,
        },
      });
      const view = {
        customerId: row.customerId,
        origin: row.origin,
        expiresAt: row.expiresAt.toISOString(),
      };
      // Same transaction as the token. Never the token or its hash.
      await audit(c.db, p, "customer_token.created", `customer_token:${row.id}`, { after: view });
      // The token leaves once, here; the stored idempotent replay never holds it.
      return { status: 201, body: { token: t.secret, ...view }, replayBody: view };
    },
  );
}
