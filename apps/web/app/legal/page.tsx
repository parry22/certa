import type { Metadata } from "next";
import Link from "next/link";
import { productName } from "@certa/config";

export const metadata: Metadata = { title: "Legal (draft)" };

const SECTIONS = [
  { id: "terms", title: "Terms of service" },
  { id: "risk", title: "Risk disclosure" },
  { id: "counterparty", title: "Counterparty" },
  { id: "privacy", title: "Privacy" },
];

/** Placeholders only. Counsel replaces every section before launch (brief, Phase 6 and 11). */
export default function Legal() {
  const name = productName();
  return (
    <main className="wrap" style={{ maxWidth: 720, paddingTop: 96, paddingBottom: 160 }}>
      <Link href="/" className="link">
        ← {name}
      </Link>
      <h1 className="h-section" style={{ marginTop: 48 }}>
        Legal, in draft
      </h1>
      <p className="lead muted" style={{ marginTop: 24 }}>
        Nothing on this page is final. Every section is a placeholder for counsel to complete before
        any live lock, and no lock on mainnet is offered until then.
      </p>
      {SECTIONS.map((s) => (
        <section key={s.id} id={s.id} style={{ marginTop: 72 }}>
          <h2 className="lead">{s.title}</h2>
          <p className="muted" style={{ marginTop: 12 }}>
            Draft. To be written by counsel.
          </p>
        </section>
      ))}
    </main>
  );
}
