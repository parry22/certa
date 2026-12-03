import type { Scope } from "@certa-fx/sdk";

/** The scopes a new key can hold, with what each allows (as the API checks them). */
export const KEY_SCOPES: Array<{ scope: Scope; label: string }> = [
  { scope: "read", label: "Read customers, quotes, locks, events, rates and limits" },
  { scope: "quote", label: "Request quotes" },
  { scope: "lock", label: "Lock, settle and cancel; customer tokens for the Lock button" },
  { scope: "admin", label: "Create customers and start KYB; manage webhooks" },
];
