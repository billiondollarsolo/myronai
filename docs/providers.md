# Outbound providers

MyronAI is **provider-agnostic** for outbound mail. Each domain has an
`outbound_provider`, and the outbound worker uses that provider's adapter to
actually send. Credentials are read from environment variables — one set per
provider — so switching provider is a domain setting + env change, no code.

Inbound mail is always handled by the self-hosted `smtp-inbound` daemon,
independent of the outbound provider.

## How a provider gets selected

1. Each `domain` row has an `outbound_provider` column
   (`resend | ses | postmark | mailgun | sendgrid | brevo | smtp | cloudflare | log`).
2. When an inbox sends, MyronAI resolves the sending domain and uses **that
   domain's** provider.
3. `DEFAULT_OUTBOUND_PROVIDER` (env, default `log`) is the fallback / default
   for newly created domains.

Set a domain's provider via the web UI (Domains) or the API:

```bash
curl -X PATCH http://localhost:8787/v1/admin/domains/<domain_id> \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"outbound_provider":"resend"}'
```

You can also set it when adding a domain (`POST /v1/admin/domains` with
`outbound_provider`). See [deliverability](./deliverability.md) for the full
domain flow.

## Provider env reference

All values come from `.env` (see `.env.example`). Set only the ones for the
provider(s) you use.

### `log` — development (default, no setup)

Prints the outbound message to the worker's stdout and marks it sent. No
credentials. Perfect for local development and the [quickstart](./quickstart.md);
nothing leaves your machine.

```bash
DEFAULT_OUTBOUND_PROVIDER=log
```

### Resend

```bash
RESEND_API_KEY=re_…
```

### Postmark

```bash
POSTMARK_API_KEY=…
```

### Mailgun

```bash
MAILGUN_API_KEY=…
MAILGUN_DOMAIN=mg.example.com
MAILGUN_REGION=us          # us | eu
```

### SendGrid

```bash
SENDGRID_API_KEY=SG.…
```

### Brevo (formerly Sendinblue)

```bash
BREVO_API_KEY=…
```

### AWS SES

```bash
SES_REGION=us-east-1
SES_ACCESS_KEY_ID=…
SES_SECRET_ACCESS_KEY=…
```

If `SES_ACCESS_KEY_ID` / `SES_SECRET_ACCESS_KEY` are omitted, the AWS SDK's
ambient credential chain is used (IAM role, `~/.aws/credentials`, etc.) — handy
when running on EC2/ECS with an instance role.

### Generic SMTP relay (any SMTP server)

Route through any SMTP submission server — your own Postfix, a corporate relay,
or a provider's SMTP endpoint.

```bash
SMTP_RELAY_HOST=smtp.example.com
SMTP_RELAY_PORT=587
SMTP_RELAY_SECURE=false      # true for implicit TLS (465); false uses STARTTLS on 587
SMTP_RELAY_USER=…
SMTP_RELAY_PASS=…
SMTP_RELAY_FROM=             # optional envelope-from override
```

### Cloudflare Email Service

Cloudflare's Email Service sends from **inside a Worker** via
`env.SEND_EMAIL.send(...)` — not over a plain HTTP API. The MyronAI adapter
therefore calls a small send-proxy Worker that you deploy to Cloudflare, which
performs the binding call.

```bash
CLOUDFLARE_EMAIL_PROXY_URL=https://your-send-proxy.workers.dev
CLOUDFLARE_EMAIL_PROXY_TOKEN=…     # shared secret the proxy checks
```

Inbound via Cloudflare Email Routing can be pointed at the `smtp-inbound`
daemon. See [deploy/fly](./deploy/fly.md) / [deploy/render](./deploy/render.md)
for exposing inbound SMTP publicly.

## Deliverability is the provider's job

Whichever provider you pick owns the sending IP reputation, bounce/complaint
feedback loops, and ultimately whether mail lands in the inbox. MyronAI is the
control plane: it composes, threads, gates, and hands the message to your
provider. Configure SPF/DKIM/DMARC for your domain against your chosen provider
— see [deliverability](./deliverability.md).
