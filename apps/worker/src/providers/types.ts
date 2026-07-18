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
  /**
   * Provider API Idempotency-Key (not a MIME header). When set, adapters send
   * it as the HTTP `Idempotency-Key` so a crash-after-accept retry de-dupes.
   */
  idempotencyKey?: string;
}

export interface SendResult {
  providerMessageId: string;
  /** Raw provider response, for debugging. */
  raw?: unknown;
}

export interface IOutboundProvider {
  readonly name: string;
  send(msg: OutboundMessage): Promise<SendResult>;
  /**
   * Optional capability negotiation for the fallback chain. Return false when
   * this provider cannot send the given message (e.g. attachments, bcc, custom
   * headers) so the chain skips it. Absent → assumed to support everything.
   */
  supports?(msg: OutboundMessage): boolean;
}

export class ProviderError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
  }
}

/** One entry in the fallback chain's attempt log. */
export interface ProviderAttempt {
  provider: string;
  error: unknown;
}

/**
 * Every provider in the chain that supported the message was tried and failed.
 * Carries the ordered attempt log for observability.
 */
export class AllProvidersFailedError extends Error {
  constructor(public readonly attempts: ProviderAttempt[]) {
    super(
      `all providers failed: ${attempts
        .map((a) => `${a.provider} (${a.error instanceof Error ? a.error.message : String(a.error)})`)
        .join("; ")}`,
    );
    this.name = "AllProvidersFailedError";
  }
}

/** No provider in the chain reported it could send the message. */
export class UnsupportedFeatureError extends Error {
  constructor(public readonly providers: string[]) {
    super(`no provider supports this message (tried: ${providers.join(", ")})`);
    this.name = "UnsupportedFeatureError";
  }
}
