// Add the Lock button: your server makes a customer token; the browser never sees your key.
// The guide shows the region of this file; `pnpm --filter @certa/docs-site typecheck` checks
// it against @certa-fx/sdk.
import { Certa } from "@certa-fx/sdk";

const certa = new Certa({
  apiKey: process.env.CERTA_API_KEY!,
  baseUrl: process.env.CERTA_API_URL!,
});
const customerId = process.env.CERTA_CUSTOMER_ID!;

// #region token
// Valid 15 minutes, for one customer, from one origin. It can only quote, lock and read.
const { token } = await certa.customerTokens.create({
  customerId,
  origin: "https://shop.example.com",
});
// #endregion

console.log(`Hand ${token} to the page.`);
