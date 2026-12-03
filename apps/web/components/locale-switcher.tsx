import { LOCALES, LOCALE_NAMES, messages, type Locale } from "../lib/i18n";

/**
 * The language switcher (W13). Renders nothing while the site has one locale; with a second
 * one it lists every locale, the current one marked. How a locale is chosen (a path prefix
 * or a query) is decided with that second locale; `?lang=` is the placeholder.
 */
export function LocaleSwitcher({ current }: { current: Locale }) {
  if (LOCALES.length < 2) return null;
  const t = messages(current);
  return (
    <nav aria-label={t.locale.label} className="flex gap-3 text-[13px] text-[#8c8c8c]">
      {LOCALES.map((l) => (
        <a
          key={l}
          href={`/?lang=${l}`}
          hrefLang={l}
          lang={l}
          aria-current={l === current ? "true" : undefined}
          className={l === current ? "text-white" : "hover:text-white"}
        >
          {LOCALE_NAMES[l]}
        </a>
      ))}
    </nav>
  );
}
