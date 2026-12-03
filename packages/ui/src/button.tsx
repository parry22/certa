import type { ButtonHTMLAttributes } from "react";
import { cn } from "./cn.js";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

// The site's pills: white for the main action, dark with a strong hairline for the rest.
const variants: Record<ButtonVariant, string> = {
  primary: "bg-accent-600 text-accent-ink hover:bg-accent-700",
  secondary:
    "border border-line-strong bg-[#141414] text-ink hover:border-white/30 hover:bg-[#1d1d1d]",
  ghost: "text-ink-muted hover:bg-surface-2 hover:text-ink",
  danger: "bg-negative text-accent-ink hover:opacity-90",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-8 px-3.5 text-[13px]",
  md: "h-10 px-5 text-sm",
  lg: "h-11 px-6 text-[15px]",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = "primary",
  size = "md",
  className,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-full font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none",
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    />
  );
}
