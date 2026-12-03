import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ACTOR_COOKIE, TOKEN_COOKIE, sessionCookie } from "./cookies";

/** Server only. Pages send the operator here when the API answers 401. */
export const EXPIRED_PATH = "/sign-out?reason=expired";

export interface Session {
  token: string;
  actor: string;
}

export async function readSession(): Promise<Session | null> {
  const jar = await cookies();
  const token = jar.get(TOKEN_COOKIE)?.value;
  const actor = jar.get(ACTOR_COOKIE)?.value?.trim();
  if (!token || !actor) return null;
  return { token, actor };
}

/** The signed-in operator, or a redirect to sign-in. */
export async function requireSession(): Promise<Session> {
  const session = await readSession();
  if (!session) redirect("/sign-in");
  return session;
}

/** Store a session. Only from a Server Function or Route Handler. */
export async function storeSession({ token, actor }: Session): Promise<void> {
  const jar = await cookies();
  jar.set(TOKEN_COOKIE, token, sessionCookie());
  jar.set(ACTOR_COOKIE, actor, sessionCookie());
}

/** Forget the session. Only from a Server Function or Route Handler. */
export async function clearSession(): Promise<void> {
  const jar = await cookies();
  for (const name of [TOKEN_COOKIE, ACTOR_COOKIE]) {
    jar.set(name, "", { ...sessionCookie(), maxAge: 0 });
  }
}
