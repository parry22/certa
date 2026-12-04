/**
 * Keeping Pyth fresh on-chain. Pyth is a pull oracle: a price is only on Base Sepolia after
 * someone posts a signed update from Pyth's Hermes service. Before quoting, the server posts
 * one for the stock if the on-chain price is older than REFRESH_AFTER_S; the update is
 * verified by Pyth's contract, so the operator key cannot change the price, only its age.
 */
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import { pythAbi } from "./abi";

export const REFRESH_AFTER_S = 30;
const DEFAULT_HERMES = "https://hermes.pyth.network";

export class PriceUnavailableError extends Error {
  override name = "PriceUnavailableError";
}

/** Signed price update data for `ids` from Hermes, as hex strings for updatePriceFeeds. */
export async function fetchHermesUpdate(
  ids: readonly Hex[],
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
  baseUrl: string = process.env.PYTH_HERMES_URL || DEFAULT_HERMES,
): Promise<Hex[]> {
  if (!apiKey) {
    throw new PriceUnavailableError(
      "Live prices are not switched on yet: the demo has no Pyth Hermes API key.",
    );
  }
  const query = ids.map((id) => `ids[]=${id}`).join("&");
  const res = await fetchImpl(`${baseUrl}/v2/updates/price/latest?${query}&encoding=hex`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new PriceUnavailableError(
      res.status === 401 || res.status === 403
        ? "Pyth refused the demo's Hermes API key."
        : `Pyth Hermes answered ${res.status}.`,
    );
  }
  const body = (await res.json()) as { binary?: { data?: unknown } };
  const data = body.binary?.data;
  if (!Array.isArray(data) || data.length === 0 || !data.every((d) => typeof d === "string")) {
    throw new PriceUnavailableError("Pyth Hermes sent no price update.");
  }
  return data.map((d: string) => (d.startsWith("0x") ? d : `0x${d}`) as Hex);
}

/** Seconds since Pyth's on-chain price for `id` was published, or null if never posted. */
export async function onchainPriceAge(
  client: PublicClient,
  pyth: Address,
  id: Hex,
  nowS: number,
): Promise<number | null> {
  try {
    const p = await client.readContract({
      address: pyth,
      abi: pythAbi,
      functionName: "getPriceUnsafe",
      args: [id],
    });
    return nowS - Number(p.publishTime);
  } catch {
    return null;
  }
}

/** Post a Hermes update for `id` if the on-chain price is missing or older than the limit. */
export async function refreshPythPrice(opts: {
  client: PublicClient;
  wallet: WalletClient;
  pyth: Address;
  id: Hex;
  apiKey: string | undefined;
  nowS: number;
}): Promise<{ refreshed: boolean; hash?: Hex }> {
  const age = await onchainPriceAge(opts.client, opts.pyth, opts.id, opts.nowS);
  if (age !== null && age <= REFRESH_AFTER_S) return { refreshed: false };
  const update = await fetchHermesUpdate([opts.id], opts.apiKey);
  const fee = await opts.client.readContract({
    address: opts.pyth,
    abi: pythAbi,
    functionName: "getUpdateFee",
    args: [update],
  });
  const account = opts.wallet.account;
  if (!account) throw new Error("operator wallet has no account");
  const hash = await opts.wallet.writeContract({
    account,
    chain: opts.wallet.chain,
    address: opts.pyth,
    abi: pythAbi,
    functionName: "updatePriceFeeds",
    args: [update],
    value: fee,
  });
  const receipt = await opts.client.waitForTransactionReceipt({ hash, timeout: 30_000 });
  if (receipt.status !== "success") throw new PriceUnavailableError("The Pyth update failed.");
  return { refreshed: true, hash };
}
