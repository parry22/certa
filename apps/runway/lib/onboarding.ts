/**
 * First Google sign-in, no questions asked: the user's organisation and company are set up
 * from what Google already told us (the email), and the company's wallet gets test funds, so
 * the first page they see can quote and lock. Every step can be changed later on Account.
 */
import { type WeaveOS } from "@weaveos/sdk";
import { COUNTRIES, setUpCompany } from "./company";
import { faucetBody } from "./faucet";

/** Mail providers whose domain says nothing about the company. */
const PERSONAL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "gmx.de",
  "gmx.net",
  "web.de",
]);

const titleCase = (s: string) =>
  s
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");

/** "ana@acme-labs.io" → "Acme Labs"; "ana.lee@gmail.com" → "Ana Lee". At most 100 characters. */
export function companyNameFromEmail(email: string): string {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  const label = PERSONAL_DOMAINS.has(domain) ? local.replace(/\+.*$/, "") : domain.split(".")[0];
  return (titleCase(label ?? "") || "My company").slice(0, 100);
}

/** The visitor's country from the host's geo header when it is one we offer; else the US. */
export function countryFromHeaders(headers: { get(name: string): string | null }): string {
  const code = headers.get("x-vercel-ip-country")?.toUpperCase();
  return code && COUNTRIES.some(([c]) => c === code) ? code : "US";
}

/**
 * Create the organisation (idempotent per user, so a repeated callback makes one) and its
 * company, then ask for test funds. Returns the ids to keep in cookies. The funds are best
 * effort: the Account page has the same button if they did not arrive.
 */
export async function onboard(
  client: (organisation?: string) => WeaveOS,
  user: { id: string; email: string },
  country: string,
): Promise<{ organisationId: string; customerId: string | null }> {
  const name = companyNameFromEmail(user.email);
  const org = await client().account.createOrganisation(
    { name },
    { idempotencyKey: `onboard-${user.id}` },
  );
  let customerId: string | null = null;
  try {
    const certa = client(org.id);
    const company = await setUpCompany(certa, { name, country }, { remember: false });
    customerId = company.id;
    await certa.sandbox
      .faucet(faucetBody(company, undefined))
      .catch((e: unknown) =>
        console.warn("[runway] first funds failed:", e instanceof Error ? e.message : e),
      );
  } catch (e) {
    // The organisation exists; Account offers the company set-up again.
    console.error("[runway] company set-up after first sign-in failed:", e);
  }
  return { organisationId: org.id, customerId };
}
