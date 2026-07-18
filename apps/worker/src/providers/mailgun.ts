import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { ProviderError } from "./types.js";

/**
 * Mailgun adapter. Requires MAILGUN_API_KEY and MAILGUN_DOMAIN.
 * Endpoint region: EU (api.eu.mailgun.net) or US (api.mailgun.net) via
 * MAILGUN_REGION=eu|us (default us).
 *
 * Uses the v3 messages endpoint with HTTP Basic auth (api key as password).
 */
export class MailgunProvider implements IOutboundProvider {
  readonly name = "mailgun";
  private apiKey: string;
  private domain: string;
  private baseUrl: string;

  constructor(apiKey: string, domain: string, region: "us" | "eu" = "us") {
    if (!apiKey) throw new ProviderError("MAILGUN_API_KEY is not set");
    if (!domain) throw new ProviderError("MAILGUN_DOMAIN is not set");
    this.apiKey = apiKey;
    this.domain = domain;
    this.baseUrl = region === "eu" ? "https://api.eu.mailgun.net" : "https://api.mailgun.net";
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const form = new FormData();
    form.set("from", msg.from);
    msg.to.forEach((t) => form.append("to", t));
    msg.cc?.forEach((c) => form.append("cc", c));
    msg.bcc?.forEach((b) => form.append("bcc", b));
    form.set("subject", msg.subject);
    if (msg.text) form.set("text", msg.text);
    if (msg.html) form.set("html", msg.html);
    if (msg.replyTo) form.set("h:Reply-To", msg.replyTo);
    for (const [k, v] of Object.entries(msg.headers ?? {})) form.set(`h:${k}`, v);
    if (msg.idempotencyKey) form.set("v:myronai-idempotency-key", msg.idempotencyKey);

    for (const att of msg.attachments ?? []) {
      form.append("attachment", new Blob([att.content], { type: att.contentType }), att.filename);
    }

    const reqHeaders: Record<string, string> = {
      authorization: `Basic ${Buffer.from(`api:${this.apiKey}`).toString("base64")}`,
    };
    if (msg.idempotencyKey) {
      reqHeaders["Idempotency-Key"] = msg.idempotencyKey;
    }

    const res = await fetch(`${this.baseUrl}/v3/${this.domain}/messages`, {
      method: "POST",
      headers: reqHeaders,
      body: form,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new ProviderError(`Mailgun API error ${res.status}: ${text}`, { status: res.status, body: text });
    }
    const json = (await res.json()) as { id: string };
    return { providerMessageId: json.id, raw: json };
  }
}
