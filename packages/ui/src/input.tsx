import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "./cn.js";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: ReactNode;
  error?: string;
  /** Text shown inside the field after the value, e.g. "USDC". */
  suffix?: string;
}

export function Input({ label, hint, error, suffix, className, id, ...props }: InputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={inputId} className="eyebrow">
        {label}
      </label>
      <div
        className={cn(
          "flex h-11 items-center rounded-lg border bg-paper px-3.5 transition-colors focus-within:border-white/40",
          error ? "border-negative" : "border-white/[0.12]",
        )}
      >
        <input
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className="tabular w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-dim"
          {...props}
        />
        {suffix ? <span className="ml-2 text-sm text-ink-muted">{suffix}</span> : null}
      </div>
      {error ? (
        <p id={`${inputId}-error`} className="text-sm text-negative">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
