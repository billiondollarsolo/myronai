import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { ProviderError } from "./types.js";

/**
 * Brevo (formerly Sendinblue) adapter. Requires BREVO_API_KEY.
 * Brevo signs DKIM for verified senders.
 * Uses the v3 SMTP transactional endpoint.
 */
export class BrevoProvider implements IOutboundProvider {
  readonly name = "brevo";
  private apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey) throw new ProviderError("BREVO_API_KEY is not set");
    this.apiKey = apiKey;
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const body = {
      sender: { email: msg.from },
      to: msg.to.map((email) => ({ email })),
      cc: msg.cc?.map((email) => ({ email })),
      bcc: msg.bcc?.map((email) => ({ email })),
      subject: msg.subject,
      textContent: msg.text,
      htmlContent: msg.html,
      replyTo: msg.replyTo ? { email: msg.replyTo } : undefined,
      headers: msg.headers,
      attachment: msg.attachments?.map((a) => ({
        name: a.filename,
        content: a.content.toString("base64"),
      })),
    };

    const reqHeaders: Record<string, string> = {
      "api-key": this.apiKey,
      "content-type": "application/json",
      accept: "application/json",
    };
    if (msg.idempotencyKey) {
      reqHeaders["Idempotency-Key"] = msg.idempotencyKey;
    }

    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: reqHeaders,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new ProviderError(`Brevo API error ${res.status}: ${text}`, { status: res.status, body: text });
    }
    const json = (await res.json()) as { messageId: string };
    return { providerMessageId: json.messageId, raw: json };
  }
}
