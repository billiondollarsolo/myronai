import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { ProviderError } from "./types.js";

/**
 * Postmark adapter. Requires POSTMARK_API_KEY.
 * Postmark signs DKIM for verified sender signatures/domains.
 */
export class PostmarkProvider implements IOutboundProvider {
  readonly name = "postmark";
  private apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey) throw new ProviderError("POSTMARK_API_KEY is not set");
    this.apiKey = apiKey;
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const body = {
      From: msg.from,
      To: msg.to.join(", "),
      Cc: msg.cc?.join(", "),
      Bcc: msg.bcc?.join(", "),
      Subject: msg.subject,
      TextBody: msg.text ?? " ",
      HtmlBody: msg.html,
      ReplyTo: msg.replyTo,
      Headers: msg.headers
        ? Object.entries(msg.headers).map(([Name, Value]) => ({ Name, Value }))
        : undefined,
      Attachments: msg.attachments?.map((a) => ({
        Name: a.filename,
        Content: a.content.toString("base64"),
        ContentType: a.contentType ?? "application/octet-stream",
      })),
    };

    const reqHeaders: Record<string, string> = {
      "x-postmark-server-token": this.apiKey,
      "content-type": "application/json",
    };
    // Postmark supports X-Idempotency-Key for safe retries after accept.
    if (msg.idempotencyKey) {
      reqHeaders["X-Idempotency-Key"] = msg.idempotencyKey;
      reqHeaders["Idempotency-Key"] = msg.idempotencyKey;
    }

    const res = await fetch("https://api.postmarkapp.com/email", {
      method: "POST",
      headers: reqHeaders,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new ProviderError(`Postmark API error ${res.status}: ${text}`, { status: res.status, body: text });
    }
    const json = (await res.json()) as { MessageID: string };
    return { providerMessageId: json.MessageID, raw: json };
  }
}
