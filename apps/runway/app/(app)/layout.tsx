import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "../../components/app-shell";
import { readKey } from "../../lib/certa";

export default async function SignedInLayout({ children }: { children: ReactNode }) {
  if (!(await readKey())) redirect("/sign-in");
  return <AppShell>{children}</AppShell>;
}
