import type { Metadata } from "next";
import { productName } from "@certa/config";
import { AppFooter, AppHeader, Badge } from "@certa/ui";
import { Notice } from "../../components/notice";
import { safeNext } from "../../lib/cookies";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

const REASONS = {
  expired: {
    tone: "caution" as const,
    title: "You were signed out",
    body: "The API stopped accepting the saved token (it may have been rotated). Sign in with the current one.",
  },
  "signed-out": {
    tone: "neutral" as const,
    title: "Signed out",
    body: "The token was removed from this browser.",
  },
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const reasonKey = sp.reason === "expired" || sp.reason === "signed-out" ? sp.reason : null;
  const reason = reasonKey ? REASONS[reasonKey] : null;
  const next = safeNext(typeof sp.next === "string" ? sp.next : "/");
  const name = productName();

  return (
    <div className="flex min-h-dvh flex-col">
      <AppHeader name={name} app="Admin console" actions={<Badge tone="caution">Internal</Badge>} />
      <main className="fyn-wrap flex flex-1 items-start justify-center py-14 sm:py-24">
        <section className="fyn-enter-1 w-full max-w-md">
          <span className="eyebrow">Operations</span>
          <h1 className="fyn-h2 mt-4 text-ink">Sign in</h1>
          <p className="mt-3 text-[15px] leading-relaxed text-ink-muted">
            Internal only. Paste the admin API token; it is checked against the API before it is
            kept.
          </p>
          {reason ? (
            <Notice tone={reason.tone} title={reason.title} className="mt-6">
              {reason.body}
            </Notice>
          ) : null}
          <div className="fyn-card mt-8 rounded-card p-5 sm:p-6">
            <SignInForm next={next} />
          </div>
        </section>
      </main>
      <AppFooter name={name} note="Internal tool. Not for customers." />
    </div>
  );
}
