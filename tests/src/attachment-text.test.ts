import { test, describe, before } from "node:test";
import assert from "node:assert/strict";

/**
 * Unit tests for the attachment text-extraction decision (borrow #4).
 *
 * The helper lives in apps/worker (a sibling package that isn't a declared
 * dependency), so we load it at runtime through a computed specifier — tsc
 * treats it as `any` and doesn't pull worker source into the tests program,
 * while tsx executes the real implementation. Same convention as dnsbl.test.ts.
 *
 * Covers the safe-type allowlist and the size bound: only text/plain, json,
 * csv, markdown under the cap are extracted; everything else → null.
 *
 * Runs as part of `pnpm --filter @myronai/tests test:unit` (imported by unit.ts).
 */

interface AttachmentTextModule {
  isExtractableType(ct: string | undefined | null): boolean;
  extractAttachmentText(
    ct: string | undefined | null,
    content: Buffer | undefined | null,
    maxBytes?: number,
  ): string | null;
  MAX_EXTRACT_BYTES: number;
}

const SPEC = "../../apps/worker/src/lib/attachment-text.js";
let mod: AttachmentTextModule;
before(async () => {
  mod = (await import(SPEC)) as unknown as AttachmentTextModule;
});

describe("attachment text extraction decision", () => {
  test("isExtractableType accepts the safe allowlist (case + charset tolerant)", () => {
    for (const ct of ["text/plain", "application/json", "text/csv", "text/markdown"]) {
      assert.equal(mod.isExtractableType(ct), true, `${ct} should be extractable`);
    }
    assert.equal(mod.isExtractableType("TEXT/PLAIN"), true);
    assert.equal(mod.isExtractableType("text/plain; charset=utf-8"), true);
  });

  test("isExtractableType rejects binary/unknown/missing types", () => {
    for (const ct of ["application/pdf", "image/png", "application/octet-stream", "text/html", "", null, undefined]) {
      assert.equal(mod.isExtractableType(ct), false, `${ct} should NOT be extractable`);
    }
  });

  test("extracts decoded text for a safe type under the cap", () => {
    const out = mod.extractAttachmentText("text/plain", Buffer.from("hello world"));
    assert.equal(out, "hello world");
    const json = mod.extractAttachmentText("application/json", Buffer.from('{"a":1}'));
    assert.equal(json, '{"a":1}');
  });

  test("trims whitespace and treats whitespace-only as null", () => {
    assert.equal(mod.extractAttachmentText("text/plain", Buffer.from("  padded  ")), "padded");
    assert.equal(mod.extractAttachmentText("text/plain", Buffer.from("   \n\t ")), null);
  });

  test("unsafe types are never extracted, even with text content", () => {
    assert.equal(mod.extractAttachmentText("application/pdf", Buffer.from("looks like text")), null);
    assert.equal(mod.extractAttachmentText("image/png", Buffer.from("PNGDATA")), null);
  });

  test("size bound: content over the cap is skipped", () => {
    const cap = mod.MAX_EXTRACT_BYTES;
    // Exactly at the cap → extracted; one byte over → null.
    const atCap = Buffer.alloc(cap, 0x61); // 'a'
    assert.equal(mod.extractAttachmentText("text/plain", atCap)!.length, cap);
    const overCap = Buffer.alloc(cap + 1, 0x61);
    assert.equal(mod.extractAttachmentText("text/plain", overCap), null);
  });

  test("custom maxBytes is honored", () => {
    assert.equal(mod.extractAttachmentText("text/plain", Buffer.from("abcdef"), 3), null);
    assert.equal(mod.extractAttachmentText("text/plain", Buffer.from("abc"), 3), "abc");
  });

  test("empty / missing content → null", () => {
    assert.equal(mod.extractAttachmentText("text/plain", Buffer.alloc(0)), null);
    assert.equal(mod.extractAttachmentText("text/plain", null), null);
    assert.equal(mod.extractAttachmentText("text/plain", undefined), null);
  });
});
