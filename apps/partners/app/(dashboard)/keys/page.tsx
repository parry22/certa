import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@certa/ui";
import { PageHead, Section } from "../../../components/page-head";
import { requireSession } from "../../../lib/certa";
import { docs } from "../../../lib/links";

export const metadata: Metadata = { title: "API keys" };

export default async function Keys() {
  const { key } = await requireSession();
  return (
    <>
      <PageHead eyebrow="API keys" title="API keys">
        <p>
          The dashboard runs on the key you signed in with. Listing, creating and revoking keys
          needs a signed-in account session, not an API key, so it is not available here yet.
        </p>
      </PageHead>

      <Section
        title="Current key"
        aside={<Badge tone="caution">{key.mode === "test" ? "Sandbox" : "Live"}</Badge>}
      >
        <dl className="text-[14px]">
          <div className="flex justify-between gap-4 border-b border-line py-3">
            <dt className="text-ink-muted">Prefix</dt>
            <dd>
              <code className="font-mono-ui text-ink">{key.prefix}…</code>
            </dd>
          </div>
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-ink-muted">Mode</dt>
            <dd className="text-ink">
              {key.mode === "test" ? "test (sandbox, Arc testnet)" : "live"}
            </dd>
          </div>
        </dl>
        <p className="mt-4 text-[13px] text-ink-muted">
          The rest of the key stays on this server, in an httpOnly cookie; it is never shown again.
          Use it from your own server as{" "}
          <code className="font-mono-ui">Authorization: Bearer sk_test_…</code>.
        </p>
      </Section>

      <Section title="More keys">
        <div className="flex flex-col gap-4 text-[14px] leading-relaxed text-ink-muted">
          <p>
            In the API, <code className="font-mono-ui text-ink">GET /v1/api-keys</code> and{" "}
            <code className="font-mono-ui text-ink">POST /v1/api-keys</code> belong to an account
            session: a person signed in to the organisation, with a role. An API key cannot create
            or list keys, so this dashboard does not show a key list it cannot load. Account sign-in
            for partners comes with a later release.
          </p>
          <p>
            In the sandbox, the way to another key today is another sandbox account: a separate
            organisation with its own customers, locks and webhooks.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link href="/sign-in#signup" className="fyn-pill-light">
              Create another sandbox account
            </Link>
            <a href={docs("/reference")} className="fyn-pill-dark">
              API reference
            </a>
          </div>
        </div>
      </Section>
    </>
  );
}
