import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { ProviderError } from "./types.js";

/**
 * Resend adapter — the recommended managed outbound provider.
 * Requires RESEND_API_KEY. Resend manages DKIM/SPF for verified domains, so
 * the per-domain dkim key here is ignored (provider owns signing).
 */
export class ResendProvider implements IOutboundProvider {
  readonly name = "resend";
  private apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey) throw new ProviderError("RESEND_API_KEY is not set");
    this.apiKey = apiKey;
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const body = {
      from: msg.from,
      to: msg.to,
      cc: msg.cc,
      bcc: msg.bcc,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      reply_to: msg.replyTo,
      headers: msg.headers,
      attachments: msg.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content.toString("base64"),
      })),
    };

    const reqHeaders: Record<string, string> = {
      authorization: `Bearer ${this.apiKey}`,
      "content-type": "application/json",
    };
    // Real provider API idempotency (not a MIME header) — crash-after-accept retries de-dupe.
    if (msg.idempotencyKey) {
      reqHeaders["Idempotency-Key"] = msg.idempotencyKey;
    }

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: reqHeaders,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new ProviderError(`Resend API error ${res.status}: ${text}`, { status: res.status, body: text });
    }

    const json = (await res.json()) as { id: string };
    return { providerMessageId: json.id, raw: json };
  }
}
