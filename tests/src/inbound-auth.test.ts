import { test, describe, before } from "node:test";
import assert from "node:assert/strict";

/**
 * Unit tests for the Cloudflare inbound adapter's token auth (borrow #5).
 *
 * The route lives in apps/api (a sibling package that isn't a declared
 * dependency of tests), so we load its exported pure `checkToken` helper at
 * runtime through a computed specifier — tsc treats it as `any` and doesn't
 * pull API source into the tests program, while tsx executes the real code.
 * Same convention as attachment-text.test.ts / dnsbl.test.ts.
 *
 * Covers: no configured token → reject; missing token → reject; wrong token →
 * reject; correct token via Bearer header or x-inbound-token → accept.
 */
interface InboundModule {
  checkToken(
    authHeader: string | undefined,
    inboundHeader: string | undefined,
    expected: string | undefined,
  ): boolean;
}

const SPEC = "../../apps/api/src/routes/inbound.js";
let mod: InboundModule;
before(async () => {
  mod = (await import(SPEC)) as InboundModule;
});

describe("cloudflare inbound token auth", () => {
  const SECRET = "s3cret-cloudflare-token";

  test("rejects when no token is configured (fail closed)", () => {
    assert.equal(mod.checkToken(`Bearer ${SECRET}`, undefined, undefined), false);
    assert.equal(mod.checkToken(`Bearer ${SECRET}`, undefined, ""), false);
  });

  test("rejects when the caller supplies no token", () => {
    assert.equal(mod.checkToken(undefined, undefined, SECRET), false);
    assert.equal(mod.checkToken("Bearer ", undefined, SECRET), false);
  });

  test("rejects a wrong token", () => {
    assert.equal(mod.checkToken(`Bearer wrong`, undefined, SECRET), false);
    assert.equal(mod.checkToken(undefined, "wrong", SECRET), false);
  });

  test("accepts the correct token via Authorization: Bearer", () => {
    assert.equal(mod.checkToken(`Bearer ${SECRET}`, undefined, SECRET), true);
    // case-insensitive scheme
    assert.equal(mod.checkToken(`bearer ${SECRET}`, undefined, SECRET), true);
  });

  test("accepts the correct token via x-inbound-token header", () => {
    assert.equal(mod.checkToken(undefined, SECRET, SECRET), true);
  });
});
