"use server";

import { call, requireSession } from "../../../lib/certa";
import { formError, type UiError } from "../../../lib/errors";
import { isUuid } from "../../../lib/validate";

export interface ReplayState {
  error: UiError | null;
  done: boolean;
}

/** POST /v1/events/{id}/replay: deliver the event again to the endpoints subscribed to it. */
export async function replayEvent(_prev: ReplayState, form: FormData): Promise<ReplayState> {
  const id = String(form.get("id") ?? "");
  if (!isUuid(id)) return { error: formError("Unknown event."), done: false };
  const { certa } = await requireSession();
  const r = await call(() => certa.events.replay(id));
  return r.ok ? { error: null, done: true } : { error: r.error, done: false };
}
