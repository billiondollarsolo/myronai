/**
 * Audit #10 — scanner failure signal must be OBSERVABLE.
 *
 * A scanner (e.g. ClamAV) outage was previously only a bare console.error and an
 * un-consumed counter — a silent outage. These tests pin the two observable
 * surfaces an operator can alert on:
 *   1. scannerFailureCount() reflects real failures (increments per failure).
 *   2. A distinct, greppable structured signal is emitted on stderr/stdout with a
 *      stable "[metric] scanner_failure" prefix that includes the scanner name.
 *
 * Pure unit test of the counting/signal logic — no queue, no network.
 * Computed specifier import so tsc keeps it 'any' and tsx runs the real .ts.
 */
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const VERDICT_SPEC = path.join(root, "apps/worker/src/lib/verdict.ts");

describe("audit #10 observable scanner failure", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let onScannerFailure: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let scannerFailureCount: any;

  before(async () => {
    ({ onScannerFailure, scannerFailureCount } = await import(VERDICT_SPEC));
  });

  /** Capture every warn/error line while running fn. */
  function captureLogs(fn: () => void): string[] {
    const lines: string[] = [];
    const origWarn = console.warn;
    const origError = console.error;
    const sink = (...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
    };
    console.warn = sink;
    console.error = sink;
    try {
      fn();
    } finally {
      console.warn = origWarn;
      console.error = origError;
    }
    return lines;
  }

  test("failure counter increments on each scanner failure", () => {
    const before = scannerFailureCount();
    captureLogs(() => onScannerFailure("clamav", false));
    assert.equal(scannerFailureCount(), before + 1);
    captureLogs(() => onScannerFailure("rspamd", false));
    assert.equal(scannerFailureCount(), before + 2);
  });

  test("emits a distinct greppable [metric] scanner_failure signal with the scanner name", () => {
    const lines = captureLogs(() => onScannerFailure("clamav", true));
    const signal = lines.find((l) => l.includes("[metric] scanner_failure"));
    assert.ok(signal, `expected a "[metric] scanner_failure" line, got: ${JSON.stringify(lines)}`);
    assert.match(signal!, /scanner[=:]?\s*clamav/, "signal must name the failing scanner");
  });

  test("fail-open/fail-closed verdict behavior is unchanged (regression guard)", () => {
    // fail-closed reject-class → reject; fail-open → null.
    const closed = onScannerFailure("clamav", true);
    assert.equal(closed.action, "reject");
    assert.equal(closed.verdict, "virus");
    const open = onScannerFailure("clamav", false);
    assert.equal(open.verdict, null);
    assert.equal(open.action, undefined);
    // Non-reject-class scanner stays fail-open even when fail-closed is on.
    assert.equal(onScannerFailure("embedding", true).verdict, null);
  });
});
