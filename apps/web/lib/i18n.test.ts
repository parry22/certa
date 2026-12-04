import { describe, expect, it } from "vitest";
import { en } from "../messages/en";
import { DEFAULT_LOCALE, LOCALES, LOCALE_NAMES, format, isLocale, messages } from "./i18n";

/** Every key path in a message tree, e.g. "nav.pool". */
function paths(tree: object, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([k, v]) =>
    typeof v === "string" ? [`${prefix}${k}`] : paths(v as object, `${prefix}${k}.`),
  );
}

function strings(tree: object): string[] {
  return Object.values(tree).flatMap((v) => (typeof v === "string" ? [v] : strings(v as object)));
}

describe("message files (W13)", () => {
  it("English is the default and only locale for now", () => {
    expect(LOCALES).toEqual(["en"]);
    expect(DEFAULT_LOCALE).toBe("en");
    expect(isLocale("en")).toBe(true);
    expect(isLocale("de")).toBe(false);
  });

  it.each(LOCALES)("%s has every English key, no more, and no empty string", (locale) => {
    const m = messages(locale);
    expect(paths(m).sort()).toEqual(paths(en).sort());
    for (const s of strings(m)) expect(s.trim()).not.toBe("");
    expect(LOCALE_NAMES[locale]).toBeTruthy();
  });

  it("keeps the same placeholders in every locale", () => {
    const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    const enStrings = strings(en);
    for (const locale of LOCALES) {
      const ls = strings(messages(locale));
      ls.forEach((s, i) => expect(placeholders(s)).toBe(placeholders(enStrings[i]!)));
    }
  });

  it("fills placeholders", () => {
    expect(format(en.header.home, { name: "WeaveOS" })).toBe("WeaveOS home");
  });
});
