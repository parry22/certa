"use client";

import { useFormStatus } from "react-dom";
import { Button, type ButtonProps } from "@certa/ui";

/** A submit button that disables itself and shows `pending` while its form is sent. */
export function SubmitButton({
  children,
  pending: pendingLabel,
  ...props
}: ButtonProps & { pending?: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending || props.disabled} {...props}>
      {pending ? (pendingLabel ?? "Working…") : children}
    </Button>
  );
}
