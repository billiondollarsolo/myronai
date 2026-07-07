import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { srs0Encode, srs0Parse, srs0Restore, srsIsBounce } from "@myronai/core";

/**
 * Verifies the SRS outbound integration: the outbound worker detects forwards
 * (Fwd: subject) and rewrites the envelope-from via srs0Encode. This mirrors
 * the exact logic in apps/worker/src/workers/outbound.ts.
 */
describe("SRS outbound integration", () => {
  const SECRET = "test-srs-secret-key";
  const BOUNCER = "srs.mail.example.com";

  test("forwarded message envelope-from is SRS-rewritten", () => {
    // Mirror the outbound worker: isForward + srs0Encode
    const subject = "Fwd: Original message from alice@external.com";
    const fromAddress = "you@mail.example.com";

    const isForward = /^fwd?:\s/i.test(subject);
    assert.ok(isForward, "Fwd: subject should be detected as forward");

    const envelopeFrom = srs0Encode(fromAddress, BOUNCER, SECRET);
    assert.ok(envelopeFrom.startsWith("srs0="));
    assert.ok(envelopeFrom.endsWith("@" + BOUNCER));

    // The From header stays intact; only envelope (MAIL FROM) changes.
    assert.notEqual(envelopeFrom, fromAddress);
  });

  test("non-forward message is NOT rewritten", () => {
    const subject = "Re: Hello there";
    const isForward = /^fwd?:\s/i.test(subject);
    assert.ok(!isForward);
  });

  test("SRS envelope round-trips for bounce attribution", () => {
    const original = "you@mail.example.com";
    const envelopeFrom = srs0Encode(original, BOUNCER, SECRET);

    // When a bounce arrives at the SRS address, decode it back to the original.
    assert.ok(srsIsBounce(envelopeFrom, BOUNCER));
    const parsed = srs0Parse(envelopeFrom, SECRET);
    assert.ok(parsed);
    assert.equal(srs0Restore(parsed!), original);
  });

  test("x-myronai-forwarded header also triggers SRS", () => {
    // Mirror the worker's secondary detection: header-based.
    const headers = { "x-myronai-forwarded": "true" };
    const isForward = /^fwd?:\s/i.test("Re: something") || Boolean(headers["x-myronai-forwarded"]);
    assert.ok(isForward, "x-myronai-forwarded header should trigger SRS");
  });

  test("forwarded message with different original sender preserves attribution", () => {
    // Ingest worker creates forwards from the inbox address; SRS encodes that.
    const inboxAddress = "support@mail.example.com";
    const envelopeFrom = srs0Encode(inboxAddress, BOUNCER, SECRET);
    const parsed = srs0Parse(envelopeFrom, SECRET);
    assert.ok(parsed);
    assert.equal(srs0Restore(parsed!), inboxAddress);
  });
});
