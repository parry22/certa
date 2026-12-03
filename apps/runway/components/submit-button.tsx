"use client";
import { useFormStatus } from "react-dom";
import { Button, type ButtonProps } from "@certa/ui";

/** A form's submit button that disables itself while the action runs. */
export function SubmitButton({
  children,
  pendingText,
  ...props
}: ButtonProps & { pendingText?: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending || props.disabled} {...props}>
      {pending ? (pendingText ?? "Working…") : children}
    </Button>
  );
}
