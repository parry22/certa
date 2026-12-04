// Add the Lock button: your server makes a customer token; the browser never sees your key.
// The guide shows the region of this file; `pnpm --filter @certa/docs-site typecheck` checks
// it against @weaveos/sdk.
import { WeaveOS } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});
const customerId = process.env.WEAVEOS_CUSTOMER_ID!;

// #region token
// Valid 15 minutes, for one customer, from one origin. It can only quote, lock and read.
const { token } = await weaveos.customerTokens.create({
  customerId,
  origin: "https://shop.example.com",
});
// #endregion

console.log(`Hand ${token} to the page.`);
