# Inbound via Cloudflare Email Routing

MyronAI can receive mail two ways:

1. **Self-hosted SMTP receiver** (`apps/smtp-inbound`) — a real MTA on port 25.
2. **Cloudflare Email Routing adapter** (this doc) — no MTA, no port 25. A tiny
   Cloudflare Worker `email()` handler POSTs the raw message to MyronAI's HTTP
   API, which stores it and enqueues the exact same `ingest` job the SMTP
   receiver produces. The whole ingest → verdict → threading pipeline is reused.

Use this when you can't (or don't want to) expose port 25 — most cloud PaaS
hosts (Fly, Railway, Render) block inbound 25.

## How it works

```
sender ──▶ Cloudflare Email Routing ──▶ Worker email() ──HTTP POST──▶ MyronAI API
                                                                  │  /internal/inbound/cloudflare
                                                                  ▼
                                                       store raw EML  +  enqueue QUEUES.ingest
                                                                  │
                                                                  ▼
                                                     existing ingest worker (verdict, threading, …)
```

The endpoint is `POST /internal/inbound/cloudflare`, authenticated with a shared
secret in `CLOUDFLARE_INBOUND_TOKEN`. It stores the raw RFC822 body and enqueues
one `ingest` job with the same payload shape the SMTP receiver uses
(`{raw_eml_ref, raw_eml_size, from, to, recipients, client_ip, helo}`). The
worker routes by recipient against the `domains` table, so the client-supplied
`from`/`to` are only used to enqueue — never trusted for authorization.

## Setup

### 1. Set the shared secret on the API

Generate a long random token and set it in the API environment:

```bash
openssl rand -hex 32           # copy the output
# then in your deploy env:
CLOUDFLARE_INBOUND_TOKEN=<that-value>
```

This is a **separate** token from `INGEST_TOKEN` (manual HTTP injection) and
`FEEDBACK_INBOUND_TOKEN` (provider bounce webhooks). Keep them distinct.

If `CLOUDFLARE_INBOUND_TOKEN` is unset, the endpoint fails closed and rejects
every request with 401.

### 2. Enable Cloudflare Email Routing

In the Cloudflare dashboard for your domain: **Email → Email Routing → Enable**.
Cloudflare adds the required MX + SPF records automatically. Verify the domain.

### 3. Deploy the Worker

Create a Worker with an `email()` handler that forwards the raw message:

```js
// worker.js
export default {
  async email(message, env, ctx) {
    // message.raw is a ReadableStream of the RFC822 bytes.
    const raw = await new Response(message.raw).arrayBuffer();

    const url = new URL(`${env.MYRONAI_API_URL}/internal/inbound/cloudflare`);
    // Pass the verified envelope so the API doesn't have to guess from headers.
    url.searchParams.set("from", message.from);
    url.searchParams.set("to", message.to);

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "message/rfc822",
        authorization: `Bearer ${env.CLOUDFLARE_INBOUND_TOKEN}`,
      },
      body: raw,
    });

    if (!res.ok) {
      // Non-2xx → tell Cloudflare to reject so the sender gets a bounce and
      // Cloudflare retries transient failures, rather than silently dropping.
      message.setReject(`MyronAI ingest failed: ${res.status}`);
    }
  },
};
```

`wrangler.toml`:

```toml
name = "myronai-inbound"
main = "worker.js"
compatibility_date = "2024-11-01"

[vars]
MYRONAI_API_URL = "https://api.your-host.example"

# Set the token as a secret, not a plaintext var:
#   wrangler secret put CLOUDFLARE_INBOUND_TOKEN
```

Deploy:

```bash
wrangler secret put CLOUDFLARE_INBOUND_TOKEN   # paste the same value as the API
wrangler deploy
```

### 4. Route addresses to the Worker

In **Email Routing → Routes**, add a catch-all (or per-address) rule that sends
mail to your Worker action. Send a test message and confirm it lands via the
usual MyronAI inbox / worker logs.

## Request contract

| | |
|---|---|
| Method | `POST /internal/inbound/cloudflare` |
| Auth | `Authorization: Bearer <CLOUDFLARE_INBOUND_TOKEN>` (or `x-inbound-token: <token>`) |
| Body | raw RFC822 message (`content-type: message/rfc822`) |
| Query (optional) | `?from=<envelope-from>&to=<envelope-to>` — preferred over header parsing |
| Success | `202 { "status": "queued", "raw_eml_ref": "inbound/…", "recipients": ["…"] }` |
| Errors | `401` bad/missing token, `422` empty body or no recipient |

Client IP is read from `cf-connecting-ip` (Cloudflare sets it) or the first
`x-forwarded-for` hop, and passed to the inbound classifier as `client_ip`.

## Trade-offs vs the self-hosted SMTP receiver

| | Cloudflare adapter | Self-hosted SMTP (`apps/smtp-inbound`) |
|---|---|---|
| Port 25 / MTA | **Not needed** — works on PaaS that blocks 25 | Requires an open, reverse-DNS'd port 25 |
| Dependency | **Cloudflare-hosted** (their Email Routing + Worker) | Fully self-contained |
| DNS | Cloudflare-managed MX/SPF | You manage MX/SPF/PTR |
| SPF/DKIM check | Trusts Cloudflare's edge; `helo` is static (`cloudflare.email`) | Real SMTP session → real `client_ip` + `helo` for verdict scoring |
| Failure mode | Worker `setReject()` bounces the sender; Cloudflare retries | Standard SMTP tempfail/retry semantics |
| Vendor lock | Tied to Cloudflare | None |

Both paths converge on the identical `ingest` job, so downstream behavior
(verdict, threading, storage) is byte-for-byte the same. Pick the SMTP receiver
when you want full control and the strongest inbound auth signals; pick the
Cloudflare adapter when you can't expose port 25.
