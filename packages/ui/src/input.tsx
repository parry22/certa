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
      <label htmlFor={inputId} className="text-sm font-medium text-ink">
        {label}
      </label>
      <div
        className={cn(
          "flex h-10 items-center rounded-control border bg-surface px-3 focus-within:ring-2 focus-within:ring-accent-500",
          error ? "border-negative" : "border-line",
        )}
      >
        <input
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className="tabular w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-muted"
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
