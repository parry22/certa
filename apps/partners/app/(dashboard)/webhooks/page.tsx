import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@certa/ui";
import { CodeBlock } from "../../../components/code-block";
import { ErrorNote } from "../../../components/error-note";
import { PageHead, Section } from "../../../components/page-head";
import { call, requireSession } from "../../../lib/certa";
import { formatUtc, VERIFY_SNIPPET } from "../../../lib/format";
import { docs } from "../../../lib/links";
import { NewWebhookForm, WebhookActions } from "./forms";

export const metadata: Metadata = { title: "Webhooks" };

export default async function Webhooks() {
  const { certa } = await requireSession();
  const list = await call(() => certa.webhooks.list());

  return (
    <>
      <PageHead
        eyebrow="Webhooks"
        title="Webhook endpoints"
        actions={
          <Link href="/events" className="fyn-pill-dark">
            Events log
          </Link>
        }
      >
        <p>
          Each event is POSTed to your endpoints, signed with the endpoint&apos;s secret in the{" "}
          <code className="font-mono-ui text-ink">WeaveOS-Signature</code> header.{" "}
          <a href={docs("/guides/webhooks")} className="text-ink underline underline-offset-2">
            Webhooks guide
          </a>
        </p>
      </PageHead>

      {list.ok ? (
        list.data.data.length === 0 ? (
          <p className="fyn-card rounded-card p-6 text-[14px] text-ink-muted">No endpoints yet.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {list.data.data.map((w) => (
              <li key={w.id} className="fyn-card min-w-0 rounded-card p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <code className="font-mono-ui min-w-0 text-[13px] break-all text-ink">
                    {w.url}
                  </code>
                  <Badge tone={w.enabled ? "positive" : "neutral"}>
                    {w.enabled ? "Enabled" : "Disabled"}
                  </Badge>
                </div>
                {w.description ? (
                  <p className="mt-2 text-[14px] text-ink-muted">{w.description}</p>
                ) : null}
                <ul className="mt-3 flex flex-wrap gap-2">
                  {w.events.map((e) => (
                    <li key={e}>
                      <code className="font-mono-ui rounded-full border border-line px-2.5 py-0.5 text-[12px] text-ink-muted">
                        {e}
                      </code>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[12px] text-ink-dim">Added {formatUtc(w.createdAt)}</p>
                <div className="mt-4 border-t border-line pt-4">
                  <WebhookActions id={w.id} />
                </div>
              </li>
            ))}
          </ul>
        )
      ) : (
        <ErrorNote error={list.error} />
      )}

      <Section title="Add an endpoint">
        <NewWebhookForm />
      </Section>

      <Section title="Verify the signature">
        <p className="mb-4 text-[14px] text-ink-muted">
          Check <code className="font-mono-ui text-ink">WeaveOS-Signature</code> on the raw body
          before you trust an event. <code className="font-mono-ui text-ink">constructEvent</code>{" "}
          from <code className="font-mono-ui text-ink">@weaveos/sdk</code> throws on a bad or stale
          (over 5 minutes) signature; <code className="font-mono-ui text-ink">verifyWebhook</code>{" "}
          returns a boolean instead.
        </p>
        <CodeBlock label="app/api/weaveos-webhook/route.ts" code={VERIFY_SNIPPET} />
      </Section>
    </>
  );
}
