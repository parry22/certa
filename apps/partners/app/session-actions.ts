"use server";

import { redirect } from "next/navigation";
import { clearKey } from "../lib/certa";

/** Sign out: forget the key. */
export async function signOut(): Promise<void> {
  await clearKey();
  redirect("/");
}
