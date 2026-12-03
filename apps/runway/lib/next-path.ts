/** Where to go after signing in: only a path on this app, never another origin or sign-in. */
export function safeNext(next: string | null | undefined): string {
  return next &&
    next.startsWith("/") &&
    !next.startsWith("//") &&
    !next.startsWith("/\\") &&
    !next.startsWith("/sign-in")
    ? next
    : "/locks";
}
