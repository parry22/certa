"use server";

import { redirect } from "next/navigation";
import { clearKey, googleSession, sessionClient } from "../lib/certa";

/** Sign out: end the Google session at the API (if any), then forget the key or session. */
export async function signOut(): Promise<void> {
  const g = await googleSession().catch(() => null);
  if (g) {
    try {
      await sessionClient(g.token).account.signOut();
    } catch (e) {
      // The cookies go anyway; the API session then ends on its own (12 idle hours).
      console.error("[partners] sign-out at the API failed:", e);
    }
  }
  await clearKey();
  redirect("/");
}
