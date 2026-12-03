// Handle webhooks safely: register an endpoint, then verify each delivery before parsing it.
// The guide shows the regions of this file; `pnpm --filter @certa/docs-site typecheck` checks
// them against @certa-fx/sdk. The handler is Express; `app`, `express` and `queue` stand in for
// your own server and job queue below.
import { Certa, type CertaEvent } from "@certa-fx/sdk";

const certa = new Certa({
  apiKey: process.env.CERTA_API_KEY!,
  baseUrl: process.env.CERTA_API_URL!,
});

// The parts of Express (and of a job queue) the handler uses.
interface Request {
  body: Buffer;
  header(name: string): string | undefined;
}
interface Response {
  sendStatus(status: number): Response;
}
declare const express: { raw(opts: { type: string }): unknown };
declare const app: {
  post(path: string, body: unknown, handler: (req: Request, res: Response) => unknown): void;
};
declare const queue: { add(event: CertaEvent): Promise<unknown> };

// #region register
const hook = await certa.webhooks.create({
  url: "https://example.com/certa/webhooks",
  events: ["lock.created", "lock.settled", "lock.cancelled", "lock.defaulted", "deposit.low"],
});
// hook.secret is shown once: store it as a secret (for example CERTA_WEBHOOK_SECRET).
// #endregion

console.log(`Endpoint ${hook.id} created; store its secret now.`);

// #region verify
import { constructEvent } from "@certa-fx/sdk";

// prettier-ignore
app.post("/certa/webhooks", express.raw({ type: "application/json" }), async (req, res) => {
  let event;
  try {
    event = await constructEvent(
      req.body.toString("utf8"),            // the raw body, exactly as received
      req.header("Certa-Signature"),
      process.env.CERTA_WEBHOOK_SECRET!,
    );
  } catch {
    return res.sendStatus(400);
  }
  res.sendStatus(200);                      // answer first, work after
  await queue.add(event);                   // dedupe on event.id in the worker
});
// #endregion
