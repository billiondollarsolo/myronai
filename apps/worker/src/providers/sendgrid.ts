import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { ProviderError } from "./types.js";

/**
 * SendGrid (Twilio) adapter. Requires SENDGRID_API_KEY.
 * SendGrid signs DKIM for authenticated senders / verified domains.
 * v3 Mail Send endpoint.
 */
export class SendGridProvider implements IOutboundProvider {
  readonly name = "sendgrid";
  private apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey) throw new ProviderError("SENDGRID_API_KEY is not set");
    this.apiKey = apiKey;
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const personalizations = [
      {
        to: msg.to.map((email) => ({ email })),
        cc: msg.cc?.map((email) => ({ email })),
        bcc: msg.bcc?.map((email) => ({ email })),
      },
    ];

    const body = {
      personalizations,
      from: { email: msg.from },
      subject: msg.subject,
      content: [
        ...(msg.text ? [{ type: "text/plain", value: msg.text }] : []),
        ...(msg.html ? [{ type: "text/html", value: msg.html }] : []),
      ],
      reply_to: msg.replyTo ? { email: msg.replyTo } : undefined,
      headers: msg.headers,
      attachments: msg.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content.toString("base64"),
        type: a.contentType ?? "application/octet-stream",
        disposition: "attachment",
      })),
    };

    const reqHeaders: Record<string, string> = {
      authorization: `Bearer ${this.apiKey}`,
      "content-type": "application/json",
    };
    if (msg.idempotencyKey) {
      // SendGrid: custom header works; also set Idempotency-Key for proxies.
      reqHeaders["Idempotency-Key"] = msg.idempotencyKey;
    }

    const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: reqHeaders,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new ProviderError(`SendGrid API error ${res.status}: ${text}`, { status: res.status, body: text });
    }

    // SendGrid returns a 202 with the message id in the X-Message-Id header
    const messageId = res.headers.get("x-message-id") ?? `sg_${Date.now()}`;
    return { providerMessageId: messageId, raw: { messageId } };
  }
}
