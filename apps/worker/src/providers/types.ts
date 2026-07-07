/**
 * Outbound provider interface. Each adapter implements this; the domain's
 * `outbound_provider` column selects which adapter sends mail for it.
 */
export interface OutboundMessage {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: Buffer; contentType?: string; cid?: string }[];
  /** DKIM signing domain + selector + key (PEM). Provider may use its own. */
  dkim?: { domainName: string; keySelector: string; privateKey: string };
  /**
   * Envelope sender (MAIL FROM / Return-Path) when it differs from the From
   * header — e.g. SRS-rewritten addresses for forwarded mail. Providers that
   * support a separate envelope-from use this; others fall back to `from`.
   */
  envelopeFrom?: string;
}

export interface SendResult {
  providerMessageId: string;
  /** Raw provider response, for debugging. */
  raw?: unknown;
}

export interface IOutboundProvider {
  readonly name: string;
  send(msg: OutboundMessage): Promise<SendResult>;
}

export class ProviderError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
  }
}
