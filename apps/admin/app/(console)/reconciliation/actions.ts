"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requestReconciliationRun, reviewRun } from "../../../lib/admin-api";
import { clearSession, readSession } from "../../../lib/session";

export interface ReviewState {
  error: string | null;
}

const RUN_ID = /^[A-Za-z0-9-]{1,100}$/;

/** POST /admin/reconciliation/:id/review as the signed-in operator, with their note. */
export async function markReviewed(_prev: ReviewState, form: FormData): Promise<ReviewState> {
  const session = await readSession();
  if (!session) redirect("/sign-in?next=/reconciliation");

  const runId = String(form.get("runId") ?? "");
  const reason = String(form.get("reason") ?? "").trim();
  if (!RUN_ID.test(runId)) return { error: "That run id is not valid. Reload the page." };
  if (reason.length < 10) {
    return {
      error:
        "Write a note of at least 10 characters: why the mismatch is understood and safe to close.",
    };
  }
  if (reason.length > 2000) return { error: "Keep the note to 2,000 characters or fewer." };

  const res = await reviewRun(session.token, runId, { actor: session.actor, reason });
  if (!res.ok) {
    if (res.error.reason === "unauthorized") {
      await clearSession();
      redirect("/sign-in?reason=expired");
    }
    if (res.error.code === "ALREADY_REVIEWED" || res.error.code === "NOTHING_TO_REVIEW") {
      revalidatePath("/reconciliation");
      return { error: `${res.error.message} Reload to see the current list.` };
    }
    return { error: res.error.message };
  }

  revalidatePath("/reconciliation");
  revalidatePath("/");
  redirect(`/reconciliation?reviewed=${encodeURIComponent(runId)}`);
}

export interface RunNowState {
  error: string | null;
  job: string | null;
}

/** Queue an on-demand reconciliation run; a mismatch shows up in the list when it finishes. */
export async function runNow(_prev: RunNowState, _form: FormData): Promise<RunNowState> {
  const session = await readSession();
  if (!session) redirect("/sign-in?next=/reconciliation");
  const res = await requestReconciliationRun(session.token);
  if (!res.ok) {
    if (res.error.reason === "unauthorized") {
      await clearSession();
      redirect("/sign-in?reason=expired");
    }
    return { error: res.error.message, job: null };
  }
  return { error: null, job: res.data.job };
}
