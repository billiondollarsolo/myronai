# Cookbook

Four copy-paste, runnable examples using the [TypeScript SDK](./sdk.md)
(`@myronai/sdk`). Each is self-contained.

Setup for all of them:

```bash
export MYRONAI_API_KEY=myronai_live_…
export MYRONAI_API_URL=http://localhost:8787
```

```ts
import { MyronAIClient } from "@myronai/sdk";
const client = new MyronAIClient({ apiKey: process.env.MYRONAI_API_KEY! });
```

---

## 1. Agent signs up for a service and reads the verification code

The flagship flow: give the agent an inbox, use that address to sign up
somewhere, then block until the verification email lands and extract the code.

```ts
async function signUpAndVerify() {
  // 1. Provision an inbox for this agent.
  const inbox = await client.inboxes.create({ display_name: "signup-bot" });
  console.log("Using address:", inbox.email_address);

  // 2. Use inbox.email_address wherever the service asks for an email.
  //    e.g. await fetch("https://service.example/signup", {
  //           method: "POST",
  //           body: JSON.stringify({ email: inbox.email_address }),
  //         });

  // 3. Wait for the code to arrive, then extract it.
  const { code, from, subject } = await client.waitForCode(inbox.id, {
    fromDomain: "service.example",   // optional: only match this sender
    timeoutMs: 120_000,              // give the email time to arrive
  });

  console.log(`Code ${code} (from ${from} — "${subject}")`);

  // 4. Submit the code to finish signup.
  //    await fetch("https://service.example/verify", {
  //      method: "POST", body: JSON.stringify({ email: inbox.email_address, code }),
  //    });
  return code;
}
```

---

## 2. Send a notification email

A one-off outbound notification. This assumes the key can send directly (an
onboard or `sender` key with `messages:send`). If your key is the `agent` preset,
the send is held for approval — see example 3.

```ts
async function notify(inboxId: string) {
  const res = await client.messages.send(
    inboxId,
    {
      to: ["ops@example.com"],
      subject: "Nightly job finished",
      text: "The 02:00 batch completed successfully. 1,204 records processed.",
      html: "<p>The 02:00 batch completed successfully. <b>1,204</b> records processed.</p>",
    },
    "nightly-job-2026-07-07",   // idempotency key — safe to retry
  );

  if ("status" in res && res.status === "pending_approval") {
    console.log("Held for approval:", res.id);
  } else {
    console.log("Sent:", res.id);
  }
}
```

---

## 3. Human-in-the-loop: agent send routed through an approval policy

With the `agent`-preset key (no `messages:send` scope), or when an approval
policy matches, a send becomes a `pending_approval` draft. A human approves it
in the web UI (Approvals) or via `POST /v1/drafts/:id/approve`; the agent waits
for the decision.

**Agent side:**

```ts
async function sendForApproval(inboxId: string) {
  const res = await client.messages.send(inboxId, {
    to: ["customer@external.com"],   // external recipient — commonly gated
    subject: "Your refund",
    text: "We've issued your refund of $42.00.",
  });

  // With the agent preset (or a matching require_approval policy),
  // this is a draft, not a sent message.
  if (!("status" in res) || res.status !== "pending_approval") {
    console.log("Sent directly (no approval needed):", res.id);
    return;
  }

  console.log("Awaiting human approval for draft", res.id);

  // Block until a human approves / edits / rejects (polls the draft).
  const decided = await client.waitForApproval(res.id, 5 * 60_000);
  console.log("Decision:", decided.state);   // "sent" | "rejected" | …
}
```

**Human side** (a person with an approval session, or automated for a demo):

```ts
// Requires a human session (better-auth cookie), not an API key.
// In the product this is one click in the Approvals queue. Programmatically:
async function approve(draftId: string, sessionFetch: typeof fetch) {
  await sessionFetch(`${process.env.MYRONAI_API_URL}/v1/drafts/${draftId}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Optional edits: { subject, text, html, to } — omit to send as-is.
    body: JSON.stringify({}),
  });
}
```

To gate on specific conditions (external recipients, attachments, size…), create
an approval policy:

```jsonc
// POST /v1/policies  (human session)
{
  "name": "Approve external + attachments",
  "scope": "org",
  "rules": [
    { "conditions": [{ "field": "recipient_is_external", "op": "true" }], "effect": "require_approval" },
    { "conditions": [{ "field": "has_attachment", "op": "true" }], "effect": "require_approval" }
  ],
  "default_effect": "allow"
}
```

---

## 4. Scheduled send

Create a draft with a future `send_at`; the housekeeping worker dispatches it
when the time arrives. You can reschedule (`send_at` = a new future time) or
cancel (`send_at: null`) before then.

```ts
async function scheduleReminder(inboxId: string) {
  const oneHour = new Date(Date.now() + 60 * 60_000).toISOString();

  const draft = await client.drafts.create(inboxId, {
    to: ["team@example.com"],
    subject: "Standup in 15 minutes",
    text: "Reminder: standup at the top of the hour.",
    send_at: oneHour,                // schedule it
  });

  console.log("Scheduled draft", draft.id, "for", draft.send_at, `(${draft.send_status})`);

  // Reschedule 30 minutes later instead:
  const later = new Date(Date.now() + 90 * 60_000).toISOString();
  await client.drafts.update(draft.id, { send_at: later });

  // …or cancel the schedule (keeps it as a plain draft):
  // await client.drafts.update(draft.id, { send_at: null });
}
```

---

See the [SDK](./sdk.md) and [API reference](./api-reference.md) for the full
surface, and the [quickstart](./quickstart.md) to get the stack running.
