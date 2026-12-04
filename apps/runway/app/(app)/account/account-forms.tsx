"use client";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition } from "react";
import { Button, Input, Money } from "@certa/ui";
import { requestFaucet, setUpCompanyAction, type CompanyState } from "../../actions";
import { ErrorNote } from "../../../components/error-note";
import { LocalTime } from "../../../components/local-time";
import { SubmitButton } from "../../../components/submit-button";
import { eurc, shortHash, usdc } from "../../../lib/format";
import type { FaucetView, UserError } from "../../../lib/types";

const selectClass =
  "h-11 w-full rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40";

export function CompanySetup({ countries }: { countries: Array<[string, string]> }) {
  const router = useRouter();
  const [state, action] = useActionState<CompanyState, FormData>(setUpCompanyAction, {});
  useEffect(() => {
    if (state.done) router.refresh();
  }, [state.done, router]);
  return (
    <form action={action} className="mt-6 flex flex-col gap-5">
      <Input
        label="Company name"
        name="company"
        autoComplete="organization"
        maxLength={200}
        required
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="company-country" className="eyebrow">
          Country
        </label>
        <select id="company-country" name="country" defaultValue="DE" className={selectClass}>
          {countries.map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {state.error ? <ErrorNote error={state.error} /> : null}
      <div>
        <SubmitButton pendingText="Setting up…">Set up company</SubmitButton>
      </div>
    </form>
  );
}

/** For a company whose checks never started (for example, created elsewhere). */
export function StartChecks() {
  const router = useRouter();
  const [state, action] = useActionState<CompanyState, FormData>(setUpCompanyAction, {});
  useEffect(() => {
    if (state.done) router.refresh();
  }, [state.done, router]);
  return (
    <form action={action} className="mt-5">
      <p className="text-[13px] text-ink-muted">Business checks have not started.</p>
      <input type="hidden" name="company" value="existing" />
      <input type="hidden" name="country" value="DE" />
      {state.error ? <ErrorNote className="mt-3" error={state.error} /> : null}
      <div className="mt-3">
        <SubmitButton size="sm" pendingText="Starting…">
          Start checks
        </SubmitButton>
      </div>
    </form>
  );
}

export function FaucetButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [grant, setGrant] = useState<FaucetView | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [withEurc, setWithEurc] = useState(false);
  return (
    <div className="mt-6">
      <label className="mb-4 flex items-center gap-2 text-[13px] text-ink-muted">
        <input
          type="checkbox"
          checked={withEurc}
          onChange={(e) => setWithEurc(e.target.checked)}
          className="h-4 w-4 accent-white"
        />
        Also send test EURC, to settle locks that deliver EURC
      </label>
      <Button
        variant="secondary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await requestFaucet({ eurc: withEurc });
            if (r.ok) {
              setGrant(r.data);
              router.refresh();
            } else setError(r.error);
          })
        }
      >
        {pending ? "Sending test tokens…" : withEurc ? "Get test USDC and EURC" : "Get test USDC"}
      </Button>
      <p className="mt-2 text-[12px] text-ink-dim">
        The sandbox faucet sends 15 test USDC, once per organisation every 24 hours: enough for
        deposits and fees on locks of a couple of hundred USDC. EURC is sent only when asked, and
        only while the faucet holds some. Please take only what you need.
      </p>
      {grant ? (
        <div className="mt-4 rounded-control border border-positive/30 bg-positive/10 px-4 py-3 text-[14px]">
          <p className="text-ink">
            Sent <Money value={usdc(grant.usdc)} display="code" />
            {grant.eurc !== "0" ? (
              <>
                {" "}
                and <Money value={eurc(grant.eurc)} display="code" />
              </>
            ) : null}
            .
          </p>
          <p className="mt-1 text-ink-muted">
            Next grant from <LocalTime iso={grant.nextAvailableAt} />.
          </p>
          <ul className="font-mono-ui mt-2 text-[12px] text-ink-dim">
            {grant.submitted.map((h) => (
              <li key={h}>{shortHash(h)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? <ErrorNote className="mt-4" error={error} /> : null}
    </div>
  );
}
