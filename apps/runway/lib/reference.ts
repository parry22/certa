/**
 * A lock's `reference`: your own label, stored by WeaveOS only (never on-chain). The API's rules
 * (LockReference in the spec): 1 to 100 characters, no control characters, no leading or
 * trailing spaces. We trim first, so only the length and control characters can fail; an empty
 * label means "no reference" and is left out of the request.
 */

export const MAX_REFERENCE_LENGTH = 100;

/** The spec's LockReference pattern, with Unicode semantics as JSON Schema means it. */
const REFERENCE_RE = /^[^\p{Cc}\s](?:[^\p{Cc}]*[^\p{Cc}\s])?$/u;

export type ReferenceCheck =
  { ok: true; reference: string | undefined } | { ok: false; message: string };

/** Trim a typed label and check it against the API's rules. Empty → no reference. */
export function checkReference(input: unknown): ReferenceCheck {
  if (input === undefined || input === null) return { ok: true, reference: undefined };
  if (typeof input !== "string") return { ok: false, message: "The label must be text." };
  const value = input.trim();
  if (value === "") return { ok: true, reference: undefined };
  // JSON Schema counts characters (code points), not UTF-16 units.
  if ([...value].length > MAX_REFERENCE_LENGTH) {
    return { ok: false, message: `Labels are at most ${MAX_REFERENCE_LENGTH} characters.` };
  }
  if (!REFERENCE_RE.test(value)) {
    return { ok: false, message: "Labels cannot contain control characters such as tabs." };
  }
  return { ok: true, reference: value };
}
