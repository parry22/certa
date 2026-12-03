import type { Metadata } from "next";
import type { ReactNode } from "react";
import { errorDocs } from "../../lib/content";

export const metadata: Metadata = { title: "Errors" };
export const dynamic = "force-static";

/** `code` spans in the spec's descriptions, rendered as code. */
function inline(text: string): ReactNode[] {
  return text
    .split(/(`[^`]+`)/)
    .map((part, i) => (part.startsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : part));
}

export default function Errors() {
  const errors = errorDocs();
  return (
    <article className="prose-docs max-w-3xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Errors</h1>
      <p>
        Every error has the same shape: <code>code</code>, <code>message</code>, <code>field</code>{" "}
        (the request field at fault, or null), <code>docsUrl</code> (a link to its entry here),{" "}
        <code>requestId</code> (quote it when you contact us) and sometimes <code>detail</code>.
        Branch on <code>code</code>, not on the message.
      </p>
      <pre className="code">
        <code>{`{
  "code": "QUOTE_EXPIRED",
  "message": "The quote expired. Get a new quote.",
  "field": "quoteId",
  "docsUrl": "…/errors#quote_expired",
  "requestId": "req_…"
}`}</code>
      </pre>
      <p>
        Retry 429, 5xx and 409 <code>IDEMPOTENCY_KEY_IN_USE</code> with backoff (the SDKs do),
        reusing the same <code>Idempotency-Key</code>. Do not retry other 4xx unchanged.
      </p>
      <table>
        <thead>
          <tr>
            <th scope="col">Code</th>
            <th scope="col">HTTP</th>
            <th scope="col">Meaning and what to do</th>
          </tr>
        </thead>
        <tbody>
          {errors.map((e) => (
            <tr key={e.code} id={e.code.toLowerCase()} className="scroll-mt-6">
              <td>
                <a href={`#${e.code.toLowerCase()}`} className="!no-underline">
                  <code>{e.code}</code>
                </a>
              </td>
              <td>{e.status}</td>
              <td>{inline(e.description)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}
