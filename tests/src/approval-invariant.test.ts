/**
 * Approval-invariant regression tests (AUDIT_RECOMMENDATIONS_2.md #1 residual):
 * the draft-send / scheduled-send paths must run the same approval policy as a
 * direct send, so an agent can't dispatch unapproved mail by saving/scheduling.
 *
 * These cover the PURE core the wiring depends on: building the policy
 * ActionContext from a draft (must include BCC), and that decideFromPolicies
 * holds an external send. Computed specifier import so tsc keeps it `any`
 * (same convention as audit-fixes.test.ts); tsx runs the real source.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const POLICY_SPEC = path.join(root, "apps/api/src/lib/policy.ts");

describe("approval invariant: draft dispatch is policy-gated", () => {
  test("draftActionContext includes to+cc+bcc recipients and the draft body size", async () => {
    const { draftActionContext } = await import(POLICY_SPEC);
    const ctx = draftActionContext(
      {
        agent_id: "agent_1",
        inbox_id: "inb_1",
        org_id: "org_1",
        to_addresses: ["to@acme.com"],
        cc_addresses: ["cc@acme.com"],
        bcc_addresses: ["secret@evil.com"],
        subject: "hello",
        text_body: "body",
        html_body: null,
      },
      ["myron.test"],
    );
    // BCC must reach the engine — omitting it was the original bypass class.
    assert.deepEqual(ctx.recipients, ["to@acme.com", "cc@acme.com", "secret@evil.com"]);
    assert.equal(ctx.action_type, "send");
    assert.equal(ctx.agent_id, "agent_1");
    assert.equal(ctx.org_id, "org_1");
    assert.ok(ctx.message_size > 0);
    assert.deepEqual(ctx.internal_domains, ["myron.test"]);
  });

  test("a require-approval-on-external policy holds a draft with an external BCC recipient", async () => {
    const { draftActionContext, decideFromPolicies } = await import(POLICY_SPEC);
    const ctx = draftActionContext(
      {
        agent_id: null,
        inbox_id: "inb_1",
        org_id: "org_1",
        to_addresses: [],
        cc_addresses: [],
        bcc_addresses: ["ceo@external.com"], // external, hidden in BCC
        subject: "wire the funds",
        text_body: "…",
        html_body: null,
      },
      ["myron.test"],
    );
    const policies = [
      {
        id: "pol_1",
        default_effect: "allow",
        rules: [{ effect: "require_approval", conditions: [{ field: "recipient_is_external" }] }],
      },
    ];
    const decision = decideFromPolicies(policies, ctx);
    assert.equal(decision.effect, "require_approval");
  });
});
