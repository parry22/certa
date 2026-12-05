/**
 * "Your company": quotes need a customer, so the signed-in organisation gets one customer of
 * its own, created on first use with a WeaveOS-held sandbox wallet (for `execution: managed`)
 * and its business checks started at once. The sandbox decides them on its own after a few
 * seconds; then the keeper approves the wallet on-chain and the status turns `approved`.
 */
import { WeaveOSError, type WeaveOS, type Customer } from "@weaveos/sdk";
import { readCustomerId, rememberCustomerId } from "./certa";

/** Marks the company's customer among the organisation's customers. */
export const COMPANY_EXTERNAL_ID = "runway-lock:company";

/** The company, or null when it has not been set up. Never throws for "not found". */
export async function findCompany(
  certa: WeaveOS,
  opts: { remember?: boolean } = {},
): Promise<Customer | null> {
  const cached = await readCustomerId();
  if (cached) {
    try {
      const c = await certa.customers.get(cached);
      if (c.externalId === COMPANY_EXTERNAL_ID) return c;
    } catch (e) {
      if (
        !(e instanceof WeaveOSError) ||
        (e.code !== "NOT_FOUND" && e.code !== "INVALID_REQUEST")
      ) {
        throw e;
      }
    }
  }
  for await (const c of certa.paginate((p) => certa.customers.list({ ...p, limit: 100 }))) {
    if (c.externalId === COMPANY_EXTERNAL_ID) {
      if (opts.remember) await rememberCustomerId(c.id);
      return c;
    }
  }
  return null;
}

/** Create the company (or find the one already there) and start its checks. Actions only. */
export async function setUpCompany(
  certa: WeaveOS,
  input: { name: string; country: string },
  opts: { remember?: boolean } = {},
): Promise<Customer> {
  let company = await findCompany(certa);
  if (!company) {
    try {
      company = await certa.customers.create({
        externalId: COMPANY_EXTERNAL_ID,
        name: input.name,
        country: input.country,
        managedWallet: true,
      });
    } catch (e) {
      // Created by a parallel request: use that one.
      if (!(e instanceof WeaveOSError) || e.code !== "CONFLICT") throw e;
      company = await findCompany(certa);
      if (!company) throw e;
    }
  }
  // A route handler sets its cookies on its own response instead.
  if (opts.remember !== false) await rememberCustomerId(company.id);
  if (company.kybStatus === "not_started") {
    await certa.customers.startKyb(company.id, { company: company.name, country: company.country });
    company = await certa.customers.get(company.id);
  }
  return company;
}

/** Countries offered for the company (ISO 3166-1 alpha-2). */
export const COUNTRIES: Array<[string, string]> = [
  ["AT", "Austria"],
  ["BE", "Belgium"],
  ["CH", "Switzerland"],
  ["DE", "Germany"],
  ["DK", "Denmark"],
  ["EE", "Estonia"],
  ["ES", "Spain"],
  ["FI", "Finland"],
  ["FR", "France"],
  ["GB", "United Kingdom"],
  ["IE", "Ireland"],
  ["IT", "Italy"],
  ["LT", "Lithuania"],
  ["LU", "Luxembourg"],
  ["NL", "Netherlands"],
  ["NO", "Norway"],
  ["PL", "Poland"],
  ["PT", "Portugal"],
  ["SE", "Sweden"],
  ["SG", "Singapore"],
  ["US", "United States"],
];
