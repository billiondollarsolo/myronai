import { createTransport } from "nodemailer";
import type { Options } from "nodemailer/lib/mailer/index.js";
import type { OutboundMessage } from "./types.js";

/**
 * Build a complete RFC822 MIME string from an OutboundMessage without sending.
 *
 * Uses nodemailer's stream transport (no network) and reads the composed
 * message back as a buffer. This is the same composer that powers real SMTP
 * sends, so the output is correct, DKIM-signable, and attachment-aware.
 */
export async function buildRawMime(msg: OutboundMessage): Promise<string> {
  const transport = createTransport({ streamTransport: true, name: "myronai.local" });
  try {
    const options: Options = {
      from: msg.from,
      to: msg.to.join(", "),
      cc: msg.cc?.join(", "),
      bcc: msg.bcc?.join(", "),
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      replyTo: msg.replyTo,
      headers: msg.headers,
      attachments: msg.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
      })),
      dkim: msg.dkim
        ? {
            domainName: msg.dkim.domainName,
            keySelector: msg.dkim.keySelector,
            privateKey: msg.dkim.privateKey,
          }
        : undefined,
    };
    const info = await transport.sendMail(options);
    // With streamTransport, info.message is a Readable stream of the raw MIME.
    const stream = info.message as unknown as NodeJS.ReadableStream;
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as unknown as ArrayBuffer));
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    transport.close();
  }
}
