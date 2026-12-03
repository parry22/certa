import { en } from "../messages/en";

/**
 * Locales the site ships (W13). English only for now; adding one means a new file under
 * messages/ typed as `Messages`, an entry here, and the switcher appears on its own.
 */
export const LOCALES = ["en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

/** Names shown in the switcher, in their own language. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English" };

/** The shape of every message file: English's keys, any string values. */
type Widen<T> = { [K in keyof T]: T[K] extends string ? string : Widen<T[K]> };
export type Messages = Widen<typeof en>;

const MESSAGES: Record<Locale, Messages> = { en };

export function isLocale(v: unknown): v is Locale {
  return typeof v === "string" && (LOCALES as readonly string[]).includes(v);
}

export function messages(locale: Locale = DEFAULT_LOCALE): Messages {
  return MESSAGES[locale];
}

/** Fills `{name}`-style placeholders. */
export function format(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, key: string) => values[key] ?? m);
}
