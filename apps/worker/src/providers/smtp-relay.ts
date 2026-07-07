import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { ProviderError } from "./types.js";
import { buildRawMime } from "./composer.js";
import { connect } from "node:net";
import { connect as tlsConnect } from "node:tls";

/**
 * Generic SMTP relay provider — the universal fallback.
 *
 * Points at any SMTP server (Mailgun's SMTP, SendGrid's, Brevo's, Gmail,
 * Postfix, Haraka, your own MTA). This means you are never locked to a single
 * vendor API: if a provider has an SMTP endpoint, this works.
 *
 * Config (SMTP_RELAY_*):
 *   SMTP_RELAY_HOST       relay host (required)
 *   SMTP_RELAY_PORT       25 / 465 / 587 (default 587)
 *   SMTP_RELAY_SECURE     true = implicit TLS on connect (465); false = STARTTLS upgrade (587)
 *   SMTP_RELAY_USER       SMTP auth username (optional)
 *   SMTP_RELAY_PASS       SMTP auth password (optional)
 *   SMTP_RELAY_FROM       force a specific envelope-from (optional; otherwise msg.from)
 *
 * Uses nodemailer's SMTP transport under the hood for correct pipelining,
 * connection pooling, STARTTLS, and DKIM handling.
 */
export class SmtpRelayProvider implements IOutboundProvider {
  readonly name = "smtp";
  private host: string;
  private port: number;
  private secure: boolean;
  private user?: string;
  private pass?: string;
  private forceFrom?: string;

  constructor(opts: {
    host: string;
    port?: number;
    secure?: boolean;
    user?: string;
    pass?: string;
    from?: string;
  }) {
    if (!opts.host) throw new ProviderError("SMTP_RELAY_HOST is not set");
    this.host = opts.host;
    this.port = opts.port ?? 587;
    this.secure = opts.secure ?? this.port === 465;
    this.user = opts.user;
    this.pass = opts.pass;
    this.forceFrom = opts.from;
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const { createTransport } = await import("nodemailer");
    const transport = createTransport({
      host: this.host,
      port: this.port,
      secure: this.secure,
      // Opportunistic STARTTLS: only upgrade if the server advertises it. Don't
      // force it (requireTLS) so plain-SMTP relays like Mailpit work.
      requireTLS: false,
      auth: this.user && this.pass ? { user: this.user, pass: this.pass } : undefined,
      // Pool to reuse connections under load.
      pool: true,
      maxConnections: 5,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });

    try {
      // Envelope sender priority: forced config > SRS-rewritten (envelopeFrom) > From header.
      // The SRS address keeps the From header intact while making forwarded mail pass SPF.
      const envelopeSender = this.forceFrom ?? msg.envelopeFrom ?? msg.from;
      const info = (await transport.sendMail({
        envelope: {
          from: envelopeSender,
          to: msg.to,
          cc: msg.cc,
          bcc: msg.bcc,
        },
        from: this.forceFrom ?? msg.from,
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
          cid: a.cid,
        })),
        dkim: msg.dkim
          ? {
              domainName: msg.dkim.domainName,
              keySelector: msg.dkim.keySelector,
              privateKey: msg.dkim.privateKey,
            }
          : undefined,
      } as Record<string, unknown>)) as { messageId?: string; response?: string };
      return {
        providerMessageId: info.messageId ?? `smtp_${Date.now()}`,
        raw: { provider: "smtp", host: this.host, response: info.response },
      };
    } catch (err) {
      throw new ProviderError(`SMTP relay send failed via ${this.host}:${this.port}`, err);
    } finally {
      transport.close();
    }
  }
}

// Re-export net/tls helpers so callers can probe reachability if desired.
export { connect, tlsConnect };
