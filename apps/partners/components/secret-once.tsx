import type { ReactNode } from "react";
import { CopyButton } from "./copy-button";

/** A secret shown once: the value, a copy button, and a warning that it will not be shown again. */
export function SecretOnce({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-card border border-caution/30 bg-caution/10 p-4" role="status">
      <p className="text-[14px] font-medium text-caution">{label}</p>
      <p className="mt-1 text-[13px] text-ink-muted">
        Copy it now and keep it somewhere safe. It is shown once and cannot be shown again.
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="font-mono-ui min-w-0 flex-1 rounded-lg border border-line bg-paper px-3 py-2 text-[12.5px] break-all text-ink">
          {value}
        </code>
        <CopyButton text={value} />
      </div>
      {children}
    </div>
  );
}
