/**
 * Pure outbound send-idempotency helpers (unit-testable without BullMQ/DB).
 *
 * Crash window: provider accepts → process dies before status='sent'.
 * Recovery: (1) if provider_message_id / x-myronai-provider-id already persisted,
 * skip re-send; (2) always pass a stable Idempotency-Key to providers that
 * support it so a pre-latch retry still de-dupes at the provider.
 */

export type OutboundMsgLatch = {
  id: string;
  status: string;
  provider_message_id?: string | null;
  headers?: Record<string, string> | null;
};

/** True when a prior attempt already got provider acceptance — do not re-send. */
export function shouldDedupeOutbound(msg: OutboundMsgLatch): boolean {
  if (msg.status === "sent" || msg.status === "delivered") return true;
  // Terminal feedback statuses: still skip re-send if we already have a provider id.
  const h = msg.headers ?? {};
  return Boolean(msg.provider_message_id || h["x-myronai-provider-id"]);
}

/**
 * Feedback terminal statuses — must never be rewritten to "sent".
 * Note: "failed" is NOT included; a latched provider accept with status=failed
 * is a false failure (post-accept side-effect crash) and should promote to sent.
 */
export function isTerminalOutboundStatus(status: string): boolean {
  return status === "bounced" || status === "complained";
}

/** Stable provider-facing idempotency key (message id). */
export function providerIdempotencyKey(messageId: string): string {
  return messageId;
}

/**
 * HTTP headers to send to the provider API (not MIME headers).
 * Resend / Postmark / others honor Idempotency-Key for de-dupe.
 */
export function providerApiHeaders(idempotencyKey: string): Record<string, string> {
  return {
    "Idempotency-Key": idempotencyKey,
    "X-Idempotency-Key": idempotencyKey,
  };
}

/**
 * Two-phase DB write after provider accept.
 * Phase 1 must complete before phase 2 so a crash mid-write still latches.
 * Exported for behavioral tests that inject a fake db.
 */
export async function persistProviderAcceptThenSent(opts: {
  messageId: string;
  provider: string;
  providerMessageId: string;
  messageIdHeader: string | null;
  baseHeaders: Record<string, string>;
  /** Injectable updater — real worker passes drizzle. */
  update: (fields: Record<string, unknown>) => Promise<void>;
}): Promise<void> {
  const headersWithProvider = {
    ...opts.baseHeaders,
    "x-myronai-provider": opts.provider,
    "x-myronai-provider-id": opts.providerMessageId,
  };

  // Phase 1 — latch acceptance while status remains non-sent.
  await opts.update({
    provider_message_id: opts.providerMessageId,
    headers: headersWithProvider,
  });

  // Phase 2 — mark sent (if this never runs, retry hits shouldDedupeOutbound).
  await opts.update({
    status: "sent",
    message_id_header: opts.messageIdHeader ?? opts.providerMessageId,
    provider_message_id: opts.providerMessageId,
    headers: headersWithProvider,
  });
}

/**
 * Simulate accept-then-crash-then-retry against a fake send + fake store.
 * Used by unit tests to prove a single provider send across the crash window.
 */
export async function runOutboundWithCrashWindow(opts: {
  msg: OutboundMsgLatch;
  send: (idempotencyKey: string) => Promise<{ provider: string; providerMessageId: string }>;
  /** Persist fields onto msg (mutates) — simulates DB. */
  persist: (fields: Partial<OutboundMsgLatch> & { headers?: Record<string, string> }) => void;
  /** If true, throw after phase-1 persist (simulate crash before status=sent). */
  crashAfterPhase1?: boolean;
}): Promise<{ deduped: boolean; sendCalls: number; status: string }> {
  let sendCalls = 0;

  // Entry latch
  if (shouldDedupeOutbound(opts.msg)) {
    if (isTerminalOutboundStatus(opts.msg.status)) {
      return { deduped: true, sendCalls: 0, status: opts.msg.status };
    }
    if (opts.msg.status !== "sent" && opts.msg.status !== "delivered") {
      opts.persist({ status: "sent" });
    }
    return {
      deduped: true,
      sendCalls: 0,
      status: opts.msg.status === "delivered" ? "delivered" : "sent",
    };
  }

  const key = providerIdempotencyKey(opts.msg.id);
  sendCalls++;
  const result = await opts.send(key);

  const baseHeaders = { ...(opts.msg.headers ?? {}), "x-myronai-idempotency-key": key };
  // Phase 1
  opts.persist({
    provider_message_id: result.providerMessageId,
    headers: {
      ...baseHeaders,
      "x-myronai-provider": result.provider,
      "x-myronai-provider-id": result.providerMessageId,
    },
  });

  if (opts.crashAfterPhase1) {
    throw new Error("simulated crash after provider accept / phase-1 latch");
  }

  // Phase 2
  opts.persist({ status: "sent" });
  return { deduped: false, sendCalls, status: "sent" };
}
