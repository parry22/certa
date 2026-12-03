import { messages } from "../lib/i18n";

/** Marks text that waits for counsel (W11): every block of /legal and /security carries it. */
export function DraftMarker() {
  return (
    <p className="font-mono-ui inline-flex rounded-full border border-white/[0.16] px-3 py-1 text-[11px] tracking-[0.12em] text-white uppercase">
      {messages().draft}
    </p>
  );
}
