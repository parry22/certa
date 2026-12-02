/**
 * Alerts (decision D5): email through the email adapter plus a Slack incoming webhook. Hard
 * breaches mention the on-call user group. No paid paging service.
 *
 * A failed channel is logged and does not stop the other channel or the monitor's tick.
 */
import type { EmailSender } from "@certa/adapters";
import type { RiskEventRecord } from "./stores.js";

export interface AlertOptions {
  email: EmailSender;
  /** Recipients; none = no email. */
  emailTo: string[];
  /** Slack incoming-webhook URL; unset = no Slack. */
  slackWebhookUrl?: string;
  /** Slack user-group id mentioned on hard breaches, e.g. S0123ABC. */
  slackOncallGroup?: string;
  environment: string;
  log: (msg: string, err?: unknown) => void;
  fetch?: typeof fetch;
}

export function describe(e: RiskEventRecord): string {
  return `${e.severity.toUpperCase()} ${e.rule} on ${e.subject}: ${e.value} (limit ${e.threshold}). Action: ${e.action}.`;
}

export class Alerter {
  constructor(private readonly o: AlertOptions) {}

  async #send(subject: string, text: string, page: boolean) {
    const jobs: Array<Promise<unknown>> = [];
    if (this.o.emailTo.length > 0) {
      for (const to of this.o.emailTo) {
        jobs.push(
          this.o.email
            .send({ to, subject, text })
            .catch((err) => this.o.log(`alert email to ${to} failed`, err)),
        );
      }
    }
    if (this.o.slackWebhookUrl) {
      const mention =
        page && this.o.slackOncallGroup ? `<!subteam^${this.o.slackOncallGroup}> ` : "";
      const f = this.o.fetch ?? fetch;
      jobs.push(
        f(this.o.slackWebhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: `${mention}*${subject}*\n${text}` }),
        })
          .then((r) => {
            if (!r.ok) throw new Error(`Slack webhook answered ${r.status}`);
          })
          .catch((err) => this.o.log("Slack alert failed", err)),
      );
    }
    await Promise.all(jobs);
  }

  async alert(e: RiskEventRecord, opts: { page: boolean }) {
    await this.#send(
      `[${this.o.environment}] Risk ${e.severity}: ${e.rule} ${e.subject}`,
      describe(e),
      opts.page,
    );
  }

  async resolved(e: RiskEventRecord) {
    await this.#send(
      `[${this.o.environment}] Resolved: ${e.rule} ${e.subject}`,
      `${e.severity} ${e.rule} on ${e.subject} has recovered.`,
      false,
    );
  }
}
