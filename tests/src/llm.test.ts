import { test, describe, before, afterEach } from "node:test";
import assert from "node:assert/strict";

/**
 * Unit tests for the LLM second-stage classifier (spam plan Phase 5).
 *
 * The scanner lives in apps/worker; loaded at runtime through a computed
 * specifier (same convention as chain.test.ts) so tsc doesn't pull worker source
 * into the tests program while tsx executes the real implementation.
 *
 * We cover (a) the pure response parser, (b) the self-gating (off unless
 * SPAM_LLM_ENABLED + ANTHROPIC_API_KEY), and (c) response → ScanResult mapping —
 * with the Anthropic call mocked via a stubbed global fetch. No live LLM.
 *
 * Runs as part of `pnpm --filter @myronai/tests test:unit` (imported by unit.ts).
 */

interface ScanResult {
  verdict: "spam" | "virus" | null;
  score?: number;
  action?: "reject" | "flag";
  labels?: string[];
  scanner: string;
}
interface Scanner {
  readonly name: string;
  scan(ctx: {
    raw: Buffer;
    from: string;
    ip?: string;
    subject?: string;
    text?: string | null;
    org_id?: string;
  }): Promise<ScanResult>;
}
interface LlmVerdict {
  label: "spam" | "ham";
  confidence: number;
  reasons: string[];
}
interface LlmModule {
  LlmScanner: new () => Scanner;
  parseLlmVerdict(text: string | null | undefined): LlmVerdict | null;
  llmEnabled(): boolean;
  _resetLlmState(): void;
}

const LLM_SPEC = "../../apps/worker/src/lib/scanners/llm.js";
let mod: LlmModule;
before(async () => {
  mod = (await import(LLM_SPEC)) as unknown as LlmModule;
});

const baseCtx = {
  raw: Buffer.from(""),
  from: "sender@example.com",
  subject: "You won a prize",
  text: "Click here to claim your million dollars now!!!",
};

// Save/restore the env + global fetch each test so cases don't leak state.
const saved = {
  enabled: process.env.SPAM_LLM_ENABLED,
  key: process.env.ANTHROPIC_API_KEY,
  fetch: globalThis.fetch,
};
afterEach(() => {
  if (saved.enabled === undefined) delete process.env.SPAM_LLM_ENABLED;
  else process.env.SPAM_LLM_ENABLED = saved.enabled;
  if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = saved.key;
  globalThis.fetch = saved.fetch;
  mod._resetLlmState();
});

/** Stub global fetch to return an Anthropic Messages API-shaped body. */
function stubFetch(body: unknown, ok = true): () => number {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return {
      ok,
      status: ok ? 200 : 500,
      async json() {
        return body;
      },
      async text() {
        return "";
      },
    } as unknown as Response;
  }) as typeof fetch;
  return () => calls;
}

/** Anthropic Messages reply carrying a JSON classifier verdict as text. */
function anthropicReply(json: unknown): unknown {
  return { content: [{ type: "text", text: JSON.stringify(json) }] };
}

describe("parseLlmVerdict", () => {
  test("parses a clean JSON verdict", () => {
    const v = mod.parseLlmVerdict('{"label":"spam","confidence":0.9,"reasons":["urgency","prize scam"]}');
    assert.deepEqual(v, { label: "spam", confidence: 0.9, reasons: ["urgency", "prize scam"] });
  });

  test("extracts JSON wrapped in prose/fences", () => {
    const v = mod.parseLlmVerdict('Here is my answer:\n```json\n{"label":"ham","confidence":0.2,"reasons":[]}\n```');
    assert.deepEqual(v, { label: "ham", confidence: 0.2, reasons: [] });
  });

  test("clamps a bad confidence to 0.5 and drops non-string reasons", () => {
    const v = mod.parseLlmVerdict('{"label":"spam","confidence":5,"reasons":["ok",7,null]}');
    assert.equal(v?.confidence, 0.5);
    assert.deepEqual(v?.reasons, ["ok"]);
  });

  test("rejects unusable shapes → null", () => {
    assert.equal(mod.parseLlmVerdict(null), null);
    assert.equal(mod.parseLlmVerdict(""), null);
    assert.equal(mod.parseLlmVerdict("no json here"), null);
    assert.equal(mod.parseLlmVerdict('{"label":"maybe"}'), null); // invalid label
    assert.equal(mod.parseLlmVerdict("{ not valid json }"), null);
  });
});

describe("llm scanner gating", () => {
  test("disabled (SPAM_LLM_ENABLED unset) → null, no LLM call", async () => {
    delete process.env.SPAM_LLM_ENABLED;
    process.env.ANTHROPIC_API_KEY = "sk-test";
    const calls = stubFetch(anthropicReply({ label: "spam", confidence: 1, reasons: ["x"] }));

    const r = await new mod.LlmScanner().scan(baseCtx);

    assert.equal(r.verdict, null);
    assert.equal(calls(), 0, "must not call the LLM when disabled");
  });

  test("enabled but no API key → null, no LLM call", async () => {
    process.env.SPAM_LLM_ENABLED = "true";
    delete process.env.ANTHROPIC_API_KEY;
    const calls = stubFetch(anthropicReply({ label: "spam", confidence: 1, reasons: ["x"] }));

    const r = await new mod.LlmScanner().scan(baseCtx);

    assert.equal(r.verdict, null);
    assert.equal(calls(), 0);
    assert.equal(mod.llmEnabled(), false);
  });
});

describe("llm scanner response mapping", () => {
  test("spam verdict → flag with reasons as labels + confidence as score", async () => {
    process.env.SPAM_LLM_ENABLED = "true";
    process.env.ANTHROPIC_API_KEY = "sk-test";
    stubFetch(anthropicReply({ label: "spam", confidence: 0.95, reasons: ["urgency", "prize scam"] }));

    const r = await new mod.LlmScanner().scan(baseCtx);

    assert.equal(r.verdict, "spam");
    assert.equal(r.action, "flag");
    assert.equal(r.score, 0.95);
    assert.deepEqual(r.labels, ["urgency", "prize scam"]);
    assert.equal(r.scanner, "llm");
  });

  test("ham verdict → clean (null)", async () => {
    process.env.SPAM_LLM_ENABLED = "true";
    process.env.ANTHROPIC_API_KEY = "sk-test";
    stubFetch(anthropicReply({ label: "ham", confidence: 0.1, reasons: [] }));

    const r = await new mod.LlmScanner().scan(baseCtx);
    assert.equal(r.verdict, null);
  });

  test("fail-open: HTTP error from the API → clean", async () => {
    process.env.SPAM_LLM_ENABLED = "true";
    process.env.ANTHROPIC_API_KEY = "sk-test";
    stubFetch({}, false);

    const r = await new mod.LlmScanner().scan(baseCtx);
    assert.equal(r.verdict, null);
  });

  test("content-hash cache: identical content is classified once", async () => {
    process.env.SPAM_LLM_ENABLED = "true";
    process.env.ANTHROPIC_API_KEY = "sk-test";
    const calls = stubFetch(anthropicReply({ label: "spam", confidence: 0.8, reasons: ["dup"] }));

    const scanner = new mod.LlmScanner();
    const first = await scanner.scan(baseCtx);
    const second = await scanner.scan(baseCtx);

    assert.equal(first.verdict, "spam");
    assert.equal(second.verdict, "spam");
    assert.equal(calls(), 1, "second identical scan must hit the cache, not the LLM");
  });
});
