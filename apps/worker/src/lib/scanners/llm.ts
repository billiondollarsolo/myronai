import { createHash } from "node:crypto";
import type { ScanResult } from "@myronai/core";
import type { Scanner, ScanContext } from "./types.js";

/**
 * LLM second-stage spam classifier (spam plan Phase 5).
 *
 * Reserved for the GRAY ZONE where cheap scanners are uncertain — the expensive
 * call should never run on obvious ham or obvious spam. Ideally the reducer
 * would gate this on the composite score being inside
 * [SPAM_LLM_UNCERTAIN_MIN, SPAM_LLM_UNCERTAIN_MAX]. But scanners run standalone
 * (the reducer doesn't feed a mid-chain composite score back into each scanner),
 * so we gate PRAGMATICALLY here:
 *   - hard off unless SPAM_LLM_ENABLED,
 *   - only-on-enable + content-hash cache + a per-day cap keep spend bounded,
 * ponytail: true band-gating on the live composite score is a follow-up for when
 * the reducer exposes it mid-chain. The uncertain-band env is validated + wired
 * so that follow-up is a call-site change, not a config change.
 *
 * Calls the Anthropic API (default model claude-opus-4-8), reusing the same
 * env-driven provider pattern as embeddings.ts (a key gates the whole thing; a
 * base-url override is respected). Returns {spam|ham, confidence, reasons[]};
 * reasons become the ScanResult labels for the "why flagged" surface.
 *
 * Fail-open: no key, cap reached, a bad/blank response, or any error → clean.
 */

// Default to the latest Claude model; override with SPAM_LLM_MODEL.
const DEFAULT_MODEL = "claude-opus-4-8";
const ANTHROPIC_DEFAULT_BASE_URL = "https://api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";
const REQUEST_TIMEOUT_MS = 15_000;

interface LlmVerdict {
  label: "spam" | "ham";
  confidence: number;
  reasons: string[];
}

/** True when an LLM provider is configured (Anthropic API key present). */
export function llmEnabled(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

/**
 * Per-invocation content-hash cache: identical content within the process
 * doesn't pay for a second call. Small bounded LRU-ish map (ponytail: a plain
 * Map with a size cap; oldest key dropped on overflow — no LRU lib).
 */
const cache = new Map<string, LlmVerdict>();
const CACHE_MAX = 500;

/** In-process fallback only when Redis is unavailable. */
let dayKey = "";
let callsToday = 0;

export class LlmScanner implements Scanner {
  readonly name = "llm";

  async scan(ctx: ScanContext): Promise<ScanResult> {
    try {
      const cfg = config();
      // Self-gate: off unless explicitly enabled AND a provider is configured.
      if (!cfg.enabled || !llmEnabled()) return { verdict: null, scanner: this.name };

      const content = buildContent(ctx);
      if (!content || content.length < 5) return { verdict: null, scanner: this.name };

      const hash = createHash("sha256").update(content).digest("hex");
      const cached = cache.get(hash);
      const verdict = cached ?? (await this.classifyCapped(content, hash, cfg));
      if (!verdict) return { verdict: null, scanner: this.name };

      if (verdict.label !== "spam") return { verdict: null, scanner: this.name };
      return {
        verdict: "spam",
        action: "flag",
        score: verdict.confidence,
        // Reasons are the explainability payload surfaced in the approvals queue.
        labels: verdict.reasons.length ? verdict.reasons : ["llm:spam"],
        scanner: this.name,
      };
    } catch (e) {
      // Fail-open: any error (network, parse, cap logic) → clean.
      console.error("[scanners] llm failed:", e instanceof Error ? e.message : e);
      return { verdict: null, scanner: this.name };
    }
  }

  /**
   * Shared daily cap via Redis INCR (shared across replicas). Increment only
   * after a successful callLlm so failures do not consume the budget. On Redis
   * error, fall back to in-process counting (never block mail).
   */
  private async classifyCapped(
    content: string,
    hash: string,
    cfg: LlmConfig,
  ): Promise<LlmVerdict | null> {
    const today = new Date().toISOString().slice(0, 10);
    const redisKey = `spam:llm:daily:${today}`;

    // Pre-check: if already over cap, skip before paying for the call.
    try {
      const { getRateLimitRedis } = await import("@myronai/queue");
      const redis = getRateLimitRedis();
      const current = Number((await redis.get(redisKey)) ?? 0);
      if (current >= cfg.dailyCap) return null;
    } catch {
      // Fall back to in-process counter for the pre-check.
      if (today !== dayKey) {
        dayKey = today;
        callsToday = 0;
      }
      if (callsToday >= cfg.dailyCap) return null;
    }

    const verdict = await this.callLlm(content, cfg);
    if (!verdict) return null; // failed call does NOT consume the cap

    // Successful call — increment shared counter.
    try {
      const { getRateLimitRedis } = await import("@myronai/queue");
      const redis = getRateLimitRedis();
      const n = await redis.incr(redisKey);
      if (n === 1) await redis.expire(redisKey, 86_400 + 3_600);
    } catch {
      if (today !== dayKey) {
        dayKey = today;
        callsToday = 0;
      }
      callsToday += 1;
    }

    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(hash, verdict);
    return verdict;
  }

  /** One Anthropic Messages API call → parsed LlmVerdict, or null on any issue. */
  private async callLlm(content: string, cfg: LlmConfig): Promise<LlmVerdict | null> {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return null;
    const baseUrl = process.env.ANTHROPIC_BASE_URL ?? ANTHROPIC_DEFAULT_BASE_URL;

    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: 256,
        system:
          "You are a spam classifier for inbound email. Given the message, decide if it is spam. " +
          "Respond with ONLY a JSON object: " +
          `{"label":"spam"|"ham","confidence":0..1,"reasons":["short phrase", ...]}. ` +
          "reasons lists the concrete signals (e.g. impersonation, urgency, mismatched reply-to). No prose.",
        messages: [{ role: "user", content: content.slice(0, 8000) }],
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const json = (await res.json()) as { content?: { type?: string; text?: string }[] };
    const text = json.content?.find((b) => b.type === "text")?.text ?? json.content?.[0]?.text;
    return parseLlmVerdict(text);
  }
}

/** Build the classifier input from the parsed subject + text the ingest supplies. */
function buildContent(ctx: ScanContext): string {
  const subject = ctx.subject ?? "";
  const body = ctx.text ?? "";
  const from = ctx.from ? `From: ${ctx.from}\n` : "";
  return `${from}Subject: ${subject}\n\n${body}`.trim();
}

interface LlmConfig {
  enabled: boolean;
  model: string;
  dailyCap: number;
  uncertainMin: number;
  uncertainMax: number;
}

/**
 * Read config live from process.env (not the memoized env()): gating flags must
 * reflect the current environment, mirroring how the registry and embeddings
 * scanner read process.env directly. Defaults match packages/config, which
 * validates + documents these vars.
 */
function config(): LlmConfig {
  const bool = (v: string | undefined): boolean => v === "true" || v === "1";
  const num = (v: string | undefined, dflt: number): number => {
    const n = v === undefined || v === "" ? NaN : Number(v);
    return Number.isFinite(n) ? n : dflt;
  };
  return {
    enabled: bool(process.env.SPAM_LLM_ENABLED),
    model: process.env.SPAM_LLM_MODEL || DEFAULT_MODEL,
    dailyCap: num(process.env.SPAM_LLM_DAILY_CAP, 200),
    uncertainMin: num(process.env.SPAM_LLM_UNCERTAIN_MIN, 3),
    uncertainMax: num(process.env.SPAM_LLM_UNCERTAIN_MAX, 10),
  };
}

/**
 * Parse the model's JSON reply into an LlmVerdict. Tolerant: extracts the first
 * JSON object even if the model wraps it in prose/fences. Returns null when the
 * shape is unusable (fail-open feeds a clean verdict upstream). Exported for
 * unit testing without a live LLM.
 */
export function parseLlmVerdict(text: string | null | undefined): LlmVerdict | null {
  if (!text) return null;
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const o = obj as { label?: unknown; confidence?: unknown; reasons?: unknown };
  const label = o.label === "spam" ? "spam" : o.label === "ham" ? "ham" : null;
  if (!label) return null;
  const confidence =
    typeof o.confidence === "number" && o.confidence >= 0 && o.confidence <= 1 ? o.confidence : 0.5;
  const reasons = Array.isArray(o.reasons)
    ? o.reasons.filter((r): r is string => typeof r === "string").slice(0, 10)
    : [];
  return { label, confidence, reasons };
}

/** Test-only: reset the in-process cache + daily cap counter between test cases. */
export function _resetLlmState(): void {
  cache.clear();
  dayKey = "";
  callsToday = 0;
}
