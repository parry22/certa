/**
 * Builds the adapter set from config. Each adapter is "mock" or "real" by config alone.
 * Real adapters are registered here as they are written (each needs approval first);
 * until then a "real" slot is a stub that fails loudly on use.
 */
import { parseRate } from "@certa/money";
import type { AdapterName, CertaConfig } from "@certa/config";
import { systemClock, type Clock } from "./clock.js";
import type { Adapters } from "./interfaces.js";
import {
  MockEmail,
  MockKyb,
  MockPriceFeed,
  MockVenue,
  MockWalletScreening,
  MockYieldSource,
} from "./mocks.js";
import { Scenario, type ScenarioStep } from "./scenario.js";

export const REAL_STUB = Symbol.for("certa.adapter.realStub");

export class AdapterNotConfiguredError extends Error {
  override name = "AdapterNotConfiguredError";
}

/**
 * A placeholder for a real adapter that has not been written yet. Any method call
 * throws; the identifying data properties (`source`, `name`) are plain strings so
 * health checks and logs can name it.
 */
export function notConfigured<T extends object>(name: AdapterName): T {
  const label = `${name}(not configured)`;
  return new Proxy({ [REAL_STUB]: name } as object, {
    get(target, prop) {
      if (prop === REAL_STUB) return name;
      if (prop === "then" || prop === "toJSON") return undefined; // not a thenable
      if (prop === "source" || prop === "name") return label;
      if (prop === "toString") return () => label;
      if (typeof prop === "symbol") return Reflect.get(target, prop);
      return () => {
        throw new AdapterNotConfiguredError(
          `Real "${name}" adapter is not implemented yet. Set CERTA_ADAPTER_${name.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}=mock.`,
        );
      };
    },
  }) as T;
}

export type RealFactories = {
  [K in AdapterName]?: () => K extends "priceFeed"
    ? Adapters["priceFeeds"]
    : K extends keyof Adapters
      ? Adapters[K]
      : never;
};

export interface CreateAdaptersOptions {
  clock?: Clock;
  scenario?: Array<ScenarioStep | string>;
  real?: RealFactories;
  /** How long the mock KYB takes to decide (default 5 minutes). */
  mockKybApproveAfterMs?: number;
}

/** Default mock market: 1 USDC = 0.918 EURC (the brief's €9,180 example). */
export const MOCK_BASE_RATES = { "USDC/EURC": parseRate("0.918", "USDC", "EURC") } as const;

export function createAdapters(
  config: CertaConfig,
  opts: CreateAdaptersOptions = {},
): Adapters & { scenario: Scenario } {
  const clock = opts.clock ?? systemClock;
  const scenario = new Scenario(clock, opts.scenario ?? []);
  const pick = <T extends object>(name: AdapterName, mock: () => T): T => {
    if (config.adapters[name] === "mock") return mock();
    const factory = opts.real?.[name] as (() => T) | undefined;
    return factory ? factory() : notConfigured<T>(name);
  };

  const mockFeeds = () => [
    new MockPriceFeed(scenario, "chainlink", MOCK_BASE_RATES),
    new MockPriceFeed(scenario, "stablefx", MOCK_BASE_RATES),
  ];
  const priceFeeds =
    config.adapters.priceFeed === "mock"
      ? mockFeeds()
      : (opts.real?.priceFeed?.() ?? [notConfigured("priceFeed")]);
  const primaryFeed = priceFeeds[0]!;

  return {
    scenario,
    priceFeeds,
    fxVenue: pick("fxVenue", () => new MockVenue(scenario, primaryFeed)),
    kyb: pick("kyb", () => new MockKyb(clock, opts.mockKybApproveAfterMs)),
    walletScreening: pick("walletScreening", () => new MockWalletScreening()),
    email: pick("email", () => new MockEmail()),
    yieldSource: pick("yieldSource", () => new MockYieldSource(clock)),
  };
}

export type AdapterKind = "mock" | "real" | "stub";

/** "mock" | "real" | "stub" — for health checks and tests. */
export function adapterKind(a: object): AdapterKind {
  if ((a as Record<symbol, unknown>)[REAL_STUB]) return "stub";
  return Symbol.for("certa.adapter.mock") in a ? "mock" : "real";
}

/**
 * What is actually wired into each adapter slot. The price-feed slot is "stub" if any
 * feed is (or if there are none), else the kind of its feeds.
 */
export function adapterKinds(adapters: Adapters): Record<AdapterName, AdapterKind> {
  const feeds = adapters.priceFeeds.map(adapterKind);
  return {
    priceFeed: feeds.length === 0 || feeds.includes("stub") ? "stub" : feeds[0]!,
    fxVenue: adapterKind(adapters.fxVenue),
    kyb: adapterKind(adapters.kyb),
    walletScreening: adapterKind(adapters.walletScreening),
    email: adapterKind(adapters.email),
    yieldSource: adapterKind(adapters.yieldSource),
  };
}
