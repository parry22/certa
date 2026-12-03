import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "../../components/app-shell";
import { hasSession } from "../../lib/certa";

export default async function SignedInLayout({ children }: { children: ReactNode }) {
  if (!(await hasSession())) redirect("/sign-in");
  return <AppShell>{children}</AppShell>;
}
