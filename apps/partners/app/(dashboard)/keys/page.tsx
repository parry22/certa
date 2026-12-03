import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { PageHead, Section } from "../../../components/page-head";
import { call, canManageKeys, requireSession, type Session } from "../../../lib/certa";
import { formatUtc } from "../../../lib/format";
import { googleClient } from "../../../lib/google";
import { docs } from "../../../lib/links";
import { NewKeyForm, RevokeKey } from "./forms";

export const metadata: Metadata = { title: "API keys" };

export default async function Keys() {
  const s = await requireSession();
  return s.kind === "key" ? <SignedInWithKey s={s} /> : <ManageKeys s={s} />;
}

/** A Google session: the organisation's keys, and (owner or admin) create and revoke. */
async function ManageKeys({ s }: { s: Extract<Session, { kind: "user" }> }) {
  const list = await call(() => s.certa.apiKeys.list());
  const manage = canManageKeys(s);
  return (
    <>
      <PageHead eyebrow="API keys" title="API keys">
        <p>
          Keys for {s.organisation.name}&apos;s servers. Send one as{" "}
          <code className="font-mono-ui text-ink">Authorization: Bearer sk_test_…</code>. A key
          cannot create or list keys; only a signed-in owner or admin can, here.
        </p>
      </PageHead>

      {list.ok ? (
        list.data.data.length === 0 ? (
          <p className="fyn-card rounded-card p-6 text-[14px] text-ink-muted">No keys yet.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {list.data.data.map((k) => (
              <li key={k.id} className="fyn-card min-w-0 rounded-card p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="min-w-0 text-[15px] text-ink">
                    {k.name}{" "}
                    <code className="font-mono-ui text-[12.5px] text-ink-muted">{k.prefix}…</code>
                  </span>
                  <Badge tone={k.revokedAt ? "neutral" : "positive"}>
                    {k.revokedAt ? "Revoked" : "Active"}
                  </Badge>
                </div>
                <ul className="mt-3 flex flex-wrap gap-2">
                  {k.scopes.map((sc) => (
                    <li key={sc}>
                      <code className="font-mono-ui rounded-full border border-line px-2.5 py-0.5 text-[12px] text-ink-muted">
                        {sc}
                      </code>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[12px] text-ink-dim">
                  Created {formatUtc(k.createdAt)} · last used{" "}
                  {k.lastUsedAt ? formatUtc(k.lastUsedAt) : "never"}
                  {k.revokedAt ? ` · revoked ${formatUtc(k.revokedAt)}` : ""}
                </p>
                {manage && !k.revokedAt ? (
                  <div className="mt-4 border-t border-line pt-4">
                    <RevokeKey id={k.id} name={k.name} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )
      ) : (
        <ErrorNote error={list.error} />
      )}

      <Section title="Create a key">
        {manage ? (
          <NewKeyForm />
        ) : (
          <p className="text-[14px] text-ink-muted">
            Creating and revoking keys needs the owner or admin role in {s.organisation.name}; you
            are {s.organisation.role}. Ask an owner.
          </p>
        )}
      </Section>
    </>
  );
}

/** Signed in with a key: show it. Keys cannot mint keys, so there is nothing to manage. */
function SignedInWithKey({ s }: { s: Extract<Session, { kind: "key" }> }) {
  const { key } = s;
  const google = googleClient() !== null;
  return (
    <>
      <PageHead eyebrow="API keys" title="API keys">
        <p>
          The dashboard runs on the key you signed in with. Listing, creating and revoking keys
          needs a signed-in account, not an API key: a key can never mint another key.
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
            session: a person signed in to the organisation, with a role.
            {google
              ? " Sign in with Google to manage keys for an organisation you own. A key-based sandbox account is a separate organisation."
              : " Account sign-in is not set up on this server."}
          </p>
          <div className="flex flex-wrap gap-3">
            {google ? (
              <Link href="/sign-in" className="fyn-pill-light">
                Sign in with Google
              </Link>
            ) : (
              <Link href="/sign-in#signup" className="fyn-pill-light">
                Create another sandbox account
              </Link>
            )}
            <a href={docs("/reference")} className="fyn-pill-dark">
              API reference
            </a>
          </div>
        </div>
      </Section>
    </>
  );
}
