# Deliverability

**Honest framing first:** MyronAI is the *control plane* for agent email. It
generates the right DNS records, verifies them, threads and gates messages, and
hands them to the outbound [provider](./providers.md) you configure. The
sending IP reputation, feedback loops, and ultimately inbox placement belong to
**that provider**. This page shows you how to configure your domain so the
provider can send authenticated mail on your behalf, and how to check that it's
working.

## SPF, DKIM, DMARC in one screen

- **SPF** — a TXT record on your domain listing who may send mail *as* it.
  Receivers check the envelope sender's domain against it. You publish your
  provider's `include:` (or MyronAI's expected value for the SMTP path).
- **DKIM** — a cryptographic signature on each message. MyronAI generates an
  **RSA keypair per domain** and publishes the public key as a TXT record at
  `<selector>._domainkey.<domain>`. Receivers verify the signature against it.
- **DMARC** — a policy TXT at `_dmarc.<domain>` that tells receivers what to do
  when SPF/DKIM alignment fails (`none` / `quarantine` / `reject`) and where to
  send aggregate reports.

All three must be published and aligned for strong deliverability. MyronAI
tracks each independently (`spf_ok`, `dkim_ok`, `dmarc_ok` on the domain).

## Add and verify a custom domain

The domain flow lives under `/v1/admin/domains` (admin/human session) and in the
web UI's **Domains** page.

### 1. Add the domain

```bash
curl -X POST http://localhost:8787/v1/admin/domains \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"name":"mail.example.com","outbound_provider":"resend"}'
```

This generates the domain's DKIM keypair and returns the exact DNS records to
publish (`dns_records`). The private key is stored in Postgres for that domain.

### 2. Fetch the records to publish

```bash
# JSON (host/value per record):
curl http://localhost:8787/v1/admin/domains/<domain_id>/records \
  -H "authorization: Bearer $MYRONAI_API_KEY"

# Or a ready-to-import BIND zone file:
curl http://localhost:8787/v1/admin/domains/<domain_id>/zone-file \
  -H "authorization: Bearer $MYRONAI_API_KEY" -O
```

The records cover SPF, DKIM (`<selector>._domainkey`), DMARC (`_dmarc`), and —
when a return-path/SRS domain is configured — the return-path record. Publish
them at your DNS provider. Also add an **MX** record pointing at the host
running `smtp-inbound` if you want to *receive* mail on this domain.

### 3. Verify

```bash
curl -X POST http://localhost:8787/v1/admin/domains/<domain_id>/verify-dns \
  -H "authorization: Bearer $MYRONAI_API_KEY"
```

This performs **live** SPF/DKIM/DMARC TXT resolution and compares against the
expected values, updating `spf_ok` / `dkim_ok` / `dmarc_ok` and
`last_checked_at`. When the domain transitions to fully verified for the first
time, a `domain.verified` event is emitted (webhook + WebSocket). The web UI
exposes the same via a "Verify" button next to copy-paste records.

## DKIM rotation

Rotate a domain's DKIM key without a signing gap:

```bash
curl -X POST http://localhost:8787/v1/admin/domains/<domain_id>/rotate-dkim \
  -H "authorization: Bearer $MYRONAI_API_KEY"
```

MyronAI generates a **new keypair with a new selector**, promotes it, and keeps
the previous selector's key active for a grace window
(`DKIM_ROTATION_GRACE_DAYS`, default 14). Publish the new TXT at
`<new_selector>._domainkey.<domain>` (returned as `new_dns_record`). Once mail
in flight has drained and the grace period passes, retire the old selector's
record. Re-run `verify-dns` after publishing.

## Return-path / SRS

For a clean bounce path and to keep SPF aligned when **forwarding**, configure a
return-path (bounce) domain and Sender Rewriting Scheme:

- Set a domain's `return_path_domain` (via `PATCH /v1/admin/domains/:id`). The
  records endpoints then include the matching return-path record.
- Set `SRS_SECRET` and `SRS_BOUNCER_DOMAIN` in the environment so forwarded mail
  gets its envelope-from rewritten — the forwarding host becomes the SPF-aligned
  sender, and bounces route back through the bouncer domain.

## Warm-up guidance

New sending domains/IPs have no reputation. Ramp gradually:

- Start with low daily volume to engaged recipients and increase over days/weeks.
- Keep bounce and complaint rates low — MyronAI records bounces/complaints as
  **suppressions** (`/v1/admin/suppressions`); respect them and don't re-send to
  suppressed addresses.
- Send consistent, wanted mail. Sudden spikes look like spam.
- If your provider offers managed IP warm-up or a shared pool, use it while your
  volume is small — reputation is theirs to manage.

## Check inbox placement

Verification tools tell you whether receivers accept and trust your mail:

- **[mail-tester.com](https://www.mail-tester.com/)** — send a test message to
  the address it gives you and get a score plus a per-check breakdown (SPF, DKIM,
  DMARC, blacklists, content). Fast feedback while you're setting records up.
- **[Google Postmaster Tools](https://postmaster.google.com/)** — once you have
  volume to Gmail, verify your domain there to see Gmail-side reputation,
  authentication pass rates, spam rate, and delivery errors over time.
- **DMARC aggregate reports** — point the `rua=` address in your DMARC record at
  a mailbox you can parse. MyronAI ingests DMARC XML and surfaces per-domain
  pass/fail counts at `/v1/admin/dmarc-reports`.

If placement is poor, the fix is almost always at the provider/DNS layer
(authentication, reputation, content), not in MyronAI — it has already done its
job by handing the provider an authenticated, well-formed message.
