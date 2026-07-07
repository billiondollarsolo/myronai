import { getProvider, resolveProviderName, type ProviderName } from "./factory.js";
import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { AllProvidersFailedError, UnsupportedFeatureError, type ProviderAttempt } from "./types.js";

/** A send result tagged with the provider that actually delivered it. */
export type ChainResult = SendResult & { provider: string };

/**
 * Resolve the ordered outbound provider chain from the environment.
 *
 * Reads `SEND_PROVIDERS` (comma-separated, ordered) directly from `process.env`,
 * mirroring how the factory already reads credentials. When unset/empty, falls
 * back to a single-element chain of the configured default provider — so
 * existing installs are byte-for-byte unchanged.
 *
 * Precedence: when `SEND_PROVIDERS` is set it is a GLOBAL override — the same
 * chain applies to every domain, ignoring a domain's per-domain
 * `outbound_provider`. (Leading with the per-domain provider is unsafe: it
 * defaults to `log`, which would no-op every send before the real chain runs.)
 */
export function resolveProviderChain(configuredDefault?: string): ProviderName[] {
  const raw = process.env.SEND_PROVIDERS;
  if (raw && raw.trim()) {
    const names = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => resolveProviderName(s));
    if (names.length > 0) return names;
  }
  return [resolveProviderName(configuredDefault)];
}

/**
 * Pure, injectable chain runner — the unit-testable core. Iterates the given
 * providers in order:
 *   - skip any whose `supports(msg)` returns false;
 *   - try `send()`; on error record `{ provider, error }` and continue;
 *   - return the first success, tagged with the delivering provider name.
 *
 * If no provider supported the message → `UnsupportedFeatureError`.
 * If every supported provider failed → `AllProvidersFailedError` (with the log).
 *
 * No internal retries: BullMQ retries the whole job, so one chain pass == one
 * observable unit.
 */
export async function _sendWithChain(
  providers: IOutboundProvider[],
  msg: OutboundMessage,
): Promise<ChainResult> {
  const attempts: ProviderAttempt[] = [];
  let anySupported = false;

  for (const provider of providers) {
    // A throwing supports() must not escape the chain — record it as a failed
    // attempt and move on (so we still fall back and log, never leak a raw error).
    if (provider.supports) {
      let ok: boolean;
      try {
        ok = provider.supports(msg) !== false;
      } catch (error) {
        anySupported = true;
        attempts.push({ provider: provider.name, error });
        continue;
      }
      if (!ok) continue;
    }
    anySupported = true;
    try {
      const result = await provider.send(msg);
      return { ...result, provider: provider.name };
    } catch (error) {
      attempts.push({ provider: provider.name, error });
    }
  }

  if (!anySupported) {
    throw new UnsupportedFeatureError(providers.map((p) => p.name));
  }
  throw new AllProvidersFailedError(attempts);
}

/**
 * Public entry: resolve the configured chain, instantiate providers via the
 * cached factory, and run the chain against `msg`.
 */
export function sendWithChain(msg: OutboundMessage, configuredDefault?: string): Promise<ChainResult> {
  const chain = resolveProviderChain(configuredDefault);
  const providers = chain.map((name) => getProvider(name));
  return _sendWithChain(providers, msg);
}
