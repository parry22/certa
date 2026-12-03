import { CopyButton } from "./copy-button";

/** A block of code with a copy button. Wraps long lines so the page never scrolls sideways. */
export function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div className="rounded-card border border-line bg-paper">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2">
        <span className="eyebrow">{label ?? "Code"}</span>
        <CopyButton text={code} />
      </div>
      <pre className="font-mono-ui overflow-x-auto p-4 text-[12.5px] leading-relaxed whitespace-pre-wrap break-all text-ink-muted">
        <code>{code}</code>
      </pre>
    </div>
  );
}
