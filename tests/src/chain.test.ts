import { test, describe, afterEach, before } from "node:test";
import assert from "node:assert/strict";

/**
 * Unit tests for the outbound provider fallback chain (pure core). Fake
 * in-memory providers are injected into the real `_sendWithChain` — no network,
 * no factory instantiation, no DB.
 *
 * The chain module lives in `apps/worker` (a sibling package that isn't a
 * declared dependency and has no build output we can import by name). We load it
 * at runtime via a dynamic import through a computed specifier so `tsc`'s
 * `rootDir` doesn't try to pull worker source into the tests program — while
 * `tsx` still executes the genuine implementation. This mirrors the repo's
 * existing convention of exercising worker logic from the tests package.
 *
 * Runs as part of `pnpm --filter @myronai/tests test:unit` (imported by unit.ts).
 */

// Minimal structural types — kept local so tsc needn't resolve worker source.
interface SendResult {
  providerMessageId: string;
  raw?: unknown;
}
interface OutboundMessage {
  from: string;
  to: string[];
  subject: string;
  text?: string;
}
interface IOutboundProvider {
  readonly name: string;
  send(msg: OutboundMessage): Promise<SendResult>;
  supports?(msg: OutboundMessage): boolean;
}
interface ChainModule {
  _sendWithChain(
    providers: IOutboundProvider[],
    msg: OutboundMessage,
  ): Promise<SendResult & { provider: string }>;
  resolveProviderChain(configuredDefault?: string): string[];
}
interface TypesModule {
  AllProvidersFailedError: new (attempts: { provider: string; error: unknown }[]) => Error & {
    attempts: { provider: string; error: unknown }[];
  };
  UnsupportedFeatureError: new (providers: string[]) => Error & { providers: string[] };
}

// Computed specifiers → tsc treats these as dynamic `any`, so worker source is
// not added to the tests compilation (no TS6059), but tsx resolves them for real.
const CHAIN_SPEC = "../../apps/worker/src/providers/chain.js";
const TYPES_SPEC = "../../apps/worker/src/providers/types.js";

let chain: ChainModule;
let types: TypesModule;
before(async () => {
  chain = (await import(CHAIN_SPEC)) as unknown as ChainModule;
  types = (await import(TYPES_SPEC)) as unknown as TypesModule;
});

const MSG: OutboundMessage = {
  from: "a@example.com",
  to: ["b@example.com"],
  subject: "hi",
  text: "hello",
};

/** Build a fake provider with configurable send/supports behavior. */
function fakeProvider(opts: {
  name: string;
  result?: SendResult;
  throws?: Error;
  supports?: boolean;
  calls?: string[];
}): IOutboundProvider {
  return {
    name: opts.name,
    supports: opts.supports === undefined ? undefined : () => opts.supports!,
    async send(_msg: OutboundMessage): Promise<SendResult> {
      opts.calls?.push(opts.name);
      if (opts.throws) throw opts.throws;
      return opts.result ?? { providerMessageId: `${opts.name}-id` };
    },
  };
}

describe("provider fallback chain", () => {
  test("(a) first provider succeeds → used, no fallback", async () => {
    const calls: string[] = [];
    const a = fakeProvider({ name: "resend", calls, result: { providerMessageId: "r-1" } });
    const b = fakeProvider({ name: "sendgrid", calls });

    const result = await chain._sendWithChain([a, b], MSG);

    assert.equal(result.provider, "resend");
    assert.equal(result.providerMessageId, "r-1");
    assert.deepEqual(calls, ["resend"], "second provider must not be called");
  });

  test("(b) first throws → second used, attempts logged", async () => {
    const calls: string[] = [];
    const a = fakeProvider({ name: "resend", calls, throws: new Error("resend down") });
    const b = fakeProvider({ name: "sendgrid", calls, result: { providerMessageId: "s-1" } });

    const result = await chain._sendWithChain([a, b], MSG);

    assert.equal(result.provider, "sendgrid");
    assert.equal(result.providerMessageId, "s-1");
    assert.deepEqual(calls, ["resend", "sendgrid"]);
  });

  test("(c) supports()=false is skipped", async () => {
    const calls: string[] = [];
    const a = fakeProvider({ name: "resend", calls, supports: false });
    const b = fakeProvider({ name: "sendgrid", calls, result: { providerMessageId: "s-1" } });

    const result = await chain._sendWithChain([a, b], MSG);

    assert.equal(result.provider, "sendgrid");
    assert.deepEqual(calls, ["sendgrid"], "unsupported provider must not send");
  });

  test("(d) all fail → AllProvidersFailedError with full attempts log", async () => {
    const a = fakeProvider({ name: "resend", throws: new Error("resend down") });
    const b = fakeProvider({ name: "sendgrid", throws: new Error("sendgrid down") });

    await assert.rejects(
      () => chain._sendWithChain([a, b], MSG),
      (err: unknown) => {
        assert.ok(err instanceof types.AllProvidersFailedError);
        const e = err as InstanceType<TypesModule["AllProvidersFailedError"]>;
        assert.equal(e.attempts.length, 2);
        assert.deepEqual(
          e.attempts.map((x) => x.provider),
          ["resend", "sendgrid"],
        );
        assert.equal((e.attempts[0]!.error as Error).message, "resend down");
        assert.equal((e.attempts[1]!.error as Error).message, "sendgrid down");
        return true;
      },
    );
  });

  test("(e) none supports → UnsupportedFeatureError", async () => {
    const a = fakeProvider({ name: "resend", supports: false });
    const b = fakeProvider({ name: "sendgrid", supports: false });

    await assert.rejects(
      () => chain._sendWithChain([a, b], MSG),
      (err: unknown) => {
        assert.ok(err instanceof types.UnsupportedFeatureError);
        const e = err as InstanceType<TypesModule["UnsupportedFeatureError"]>;
        assert.deepEqual(e.providers, ["resend", "sendgrid"]);
        return true;
      },
    );
  });

  test("a supported-but-failing provider outranks an unsupported one", async () => {
    // One unsupported (skipped) + one supported that fails → AllProvidersFailed.
    const a = fakeProvider({ name: "resend", supports: false });
    const b = fakeProvider({ name: "sendgrid", throws: new Error("boom") });

    await assert.rejects(
      () => chain._sendWithChain([a, b], MSG),
      (err: unknown) => err instanceof types.AllProvidersFailedError,
    );
  });

  test("a throwing supports() is caught, logged, and the chain falls through", async () => {
    const calls: string[] = [];
    const a: IOutboundProvider = {
      name: "resend",
      supports() {
        throw new Error("supports boom");
      },
      async send() {
        calls.push("resend");
        return { providerMessageId: "r" };
      },
    };
    const b = fakeProvider({ name: "sendgrid", calls, result: { providerMessageId: "s-1" } });

    const result = await chain._sendWithChain([a, b], MSG);
    assert.equal(result.provider, "sendgrid");
    assert.deepEqual(calls, ["sendgrid"], "provider whose supports() throws must not send");
  });

  test("every supports() throws → AllProvidersFailedError (not Unsupported), with attempts", async () => {
    const mk = (name: string): IOutboundProvider => ({
      name,
      supports() {
        throw new Error(`${name} supports boom`);
      },
      async send() {
        return { providerMessageId: name };
      },
    });

    await assert.rejects(
      () => chain._sendWithChain([mk("resend"), mk("sendgrid")], MSG),
      (err: unknown) => {
        assert.ok(err instanceof types.AllProvidersFailedError);
        const e = err as InstanceType<TypesModule["AllProvidersFailedError"]>;
        assert.equal(e.attempts.length, 2);
        return true;
      },
    );
  });
});

describe("resolveProviderChain (env → ordered chain)", () => {
  const saved = { send: process.env.SEND_PROVIDERS, def: process.env.DEFAULT_OUTBOUND_PROVIDER };

  afterEach(() => {
    if (saved.send === undefined) delete process.env.SEND_PROVIDERS;
    else process.env.SEND_PROVIDERS = saved.send;
    if (saved.def === undefined) delete process.env.DEFAULT_OUTBOUND_PROVIDER;
    else process.env.DEFAULT_OUTBOUND_PROVIDER = saved.def;
  });

  test("unset SEND_PROVIDERS → single default chain (back-compat)", () => {
    delete process.env.SEND_PROVIDERS;
    process.env.DEFAULT_OUTBOUND_PROVIDER = "resend";
    assert.deepEqual(chain.resolveProviderChain(), ["resend"]);
  });

  test("empty/whitespace SEND_PROVIDERS → single default chain", () => {
    process.env.SEND_PROVIDERS = "   ";
    process.env.DEFAULT_OUTBOUND_PROVIDER = "sendgrid";
    assert.deepEqual(chain.resolveProviderChain(), ["sendgrid"]);
  });

  test("configured default arg wins over env default when chain unset", () => {
    delete process.env.SEND_PROVIDERS;
    process.env.DEFAULT_OUTBOUND_PROVIDER = "resend";
    assert.deepEqual(chain.resolveProviderChain("postmark"), ["postmark"]);
  });

  test("SEND_PROVIDERS parses an ordered comma list, trimming blanks", () => {
    process.env.SEND_PROVIDERS = " resend , sendgrid ,, ses ";
    assert.deepEqual(chain.resolveProviderChain(), ["resend", "sendgrid", "ses"]);
  });

  test("unknown names in the chain normalize to 'log'", () => {
    process.env.SEND_PROVIDERS = "bogus,resend";
    assert.deepEqual(chain.resolveProviderChain(), ["log", "resend"]);
  });
});
