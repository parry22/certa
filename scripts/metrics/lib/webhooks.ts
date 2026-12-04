/**
 * A webhook receiver the metrics start themselves (never a public request bin): it checks each
 * delivery's WeaveOS-Signature with the endpoint's secret and records the events it accepted.
 * The hosted API delivers only to public https URLs, so the operator exposes the port (for
 * example with a tunnel of their own) and passes that URL; without one, the metrics read the
 * delivery log instead.
 */
import { createServer, type Server } from "node:http";
import { verifyWebhook } from "@weaveos/sdk";

export interface Received {
  id: string;
  type: string;
  lockId: string | null;
  at: number;
  verified: boolean;
}

export class Receiver {
  readonly events = new Map<string, Received>();
  /** Requests whose signature did not check out. */
  rejected = 0;
  duplicates = 0;
  secret: string | null = null;
  private server: Server | null = null;

  async start(port: number): Promise<void> {
    this.server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString("utf8")));
      req.on("end", () => {
        void this.accept(body, req.headers["weaveos-signature"]).then((status) => {
          res.statusCode = status;
          res.end();
        });
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "0.0.0.0", resolve);
    });
  }

  private async accept(body: string, header: string | string[] | undefined): Promise<number> {
    const sig = Array.isArray(header) ? header[0] : header;
    const ok = this.secret ? await verifyWebhook(body, sig, this.secret) : false;
    if (!ok) {
      this.rejected++;
      return 400;
    }
    const e = JSON.parse(body) as { id: string; type: string; data?: { id?: string } };
    if (this.events.has(e.id)) this.duplicates++;
    else {
      this.events.set(e.id, {
        id: e.id,
        type: e.type,
        lockId: e.data?.id ?? null,
        at: Date.now(),
        verified: true,
      });
    }
    return 204;
  }

  has(type: string, lockId: string) {
    for (const e of this.events.values()) if (e.type === type && e.lockId === lockId) return true;
    return false;
  }

  async stop() {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
