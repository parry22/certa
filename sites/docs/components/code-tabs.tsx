"use client";

import { useState, type KeyboardEvent } from "react";

export interface CodeTab {
  id: string;
  label: string;
  code: string;
}

/** Accessible tabs (WAI-ARIA tabs pattern) over code samples. */
export function CodeTabs({ tabs, label }: { tabs: CodeTab[]; label: string }) {
  const [active, setActive] = useState(0);
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    const next = (active + d + tabs.length) % tabs.length;
    setActive(next);
    document.getElementById(`tab-${tabs[next]!.id}`)?.focus();
  };
  return (
    <div className="mt-4">
      <div role="tablist" aria-label={label} className="flex gap-1 border-b border-line">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            role="tab"
            type="button"
            aria-selected={i === active}
            aria-controls={`panel-${t.id}`}
            tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
            onKeyDown={onKey}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${
              i === active ? "border-accent-600 font-medium" : "border-transparent text-ink-muted"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t, i) => (
        <div
          key={t.id}
          id={`panel-${t.id}`}
          role="tabpanel"
          aria-labelledby={`tab-${t.id}`}
          hidden={i !== active}
          tabIndex={0}
        >
          <pre className="code mt-3">
            <code>{t.code}</code>
          </pre>
        </div>
      ))}
    </div>
  );
}
