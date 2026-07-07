import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";

/**
 * Log provider — the default for local/dev. Does NOT send real mail; just
 * records what would have been sent. Lets you run the whole stack with zero
 * external provider config.
 */
export class LogProvider implements IOutboundProvider {
  readonly name = "log";

  async send(msg: OutboundMessage): Promise<SendResult> {
    const id = `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    console.log(
      `\n┌─── [log provider] would send ───────────────────────\n` +
        `│ from: ${msg.from}\n` +
        `│ to:   ${msg.to.join(", ")}\n` +
        `│ cc:   ${(msg.cc ?? []).join(", ") || "-"}\n` +
        `│ subj: ${msg.subject}\n` +
        `│ ── text ──\n${(msg.text ?? "").split("\n").map((l) => `│ ${l}`).join("\n")}\n` +
        `└────────────────────────────────────────────────────\n`,
    );
    return { providerMessageId: id, raw: { logged: true } };
  }
}
