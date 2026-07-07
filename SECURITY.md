# Security Policy

MyronAI is self-hosted, agent-native email infrastructure. Because it sends,
receives, and stores mail on your behalf, we take security reports seriously and
appreciate responsible disclosure.

## Reporting a vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.** Public
issues expose the problem before a fix is available and put every self-hoster at
risk.

Instead, report privately via either channel:

- **GitHub Security Advisory** (preferred): open a private advisory at
  https://github.com/billiondollarsolo/myronai/security/advisories/new
- **Email**: security@ (the maintainers' security alias)

Please include:

- A description of the vulnerability and its impact.
- Steps to reproduce, or a proof-of-concept.
- Affected version / commit, and your deployment topology if relevant.

We aim to acknowledge reports within a few business days and will keep you
informed as we investigate and prepare a fix. We are happy to credit reporters
in the advisory unless you prefer to remain anonymous.

## Hardening checklist for self-hosting

Running your own mail infrastructure means you own its security posture. Before
exposing a MyronAI deployment to the internet, work through this list:

- **Set a strong `BETTER_AUTH_SECRET`.** This secret signs auth sessions. It is
  **required in production** — the process refuses to start if it is missing, too
  short (< 32 chars), or left at the shipped placeholder. Generate one with:

  ```sh
  openssl rand -base64 48
  ```

- **Put the inbound SMTP daemon behind TLS and/or a filtering relay.** The
  inbound listener accepts plaintext mail by design (see below). In production,
  terminate/advertise STARTTLS (`SMTP_TLS_CERT_PATH` + `SMTP_TLS_KEY_PATH`) and
  front it with a filtering relay or spam scanner (e.g. Rspamd via `RSPAMD_URL`)
  rather than exposing the raw daemon directly to port 25. Cap abusive clients
  with `SMTP_MAX_CONNECTIONS`.

- **Restrict admin endpoints.** The `/v1/admin/*` routes control plans, quotas,
  and provider configuration. Do not expose them to untrusted networks — put
  them behind your reverse proxy's auth/allowlist, a VPN, or network policy, in
  addition to application-level auth.

- **Rotate DKIM keys.** Rotate signing selectors periodically. MyronAI supports a
  grace period (`DKIM_ROTATION_GRACE_DAYS`) during which the previous selector
  stays valid so in-flight mail continues to verify.

- **Keep providers' webhook secrets set.** Configure and verify the webhook
  signing secrets for any outbound provider you use
  (`RESEND_WEBHOOK_SECRET`, `SENDGRID_WEBHOOK_VERIFICATION_KEY`,
  `FEEDBACK_INBOUND_TOKEN`, etc.) so bounce/complaint feedback cannot be spoofed.

- **Protect the datastores.** `DATABASE_URL`, `REDIS_URL`, and S3 credentials
  grant full access to stored mail. Keep them on a private network and never
  reuse the local dev defaults in production.

## A note on inbound SMTP

**The inbound SMTP path accepts mail from anyone by design.** This is how email
works — any sender on the internet can connect and attempt delivery. MyronAI does
not authenticate inbound senders at the SMTP conversation; instead, filtering,
spam scoring, and policy enforcement happen at **ingest**, after the message is
accepted. Treat the inbound daemon as an untrusted entry point: keep it behind
TLS and a filtering relay, and rely on ingest-time filtering (and your own
downstream rules) rather than the SMTP handshake for trust decisions.
