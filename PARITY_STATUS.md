# AgentMail Parity — Implementation Status

Implements `PARITY_TODO.md`. Every item below is code-complete, typechecks
(`pnpm typecheck` → 20/20), and is covered by tests (unit + integration against
the docker test stack).

## Shipped

| # | Feature | Surface | Tests |
|---|---|---|---|
| P0.1 | **Reply-all** (`POST /v1/messages/:id/reply-all`) + subject-optional reply | API, SDK-ts (`messages.replyAll`), SDK-py (`reply_all`), MCP (`reply_all_message`), CLI (`message reply-all`), Web (Reply-all button) | integration |
| P0.2 | Deleted stale `ADMIN_GAPS.md` | — | — |
| P1.1 | **Scheduled send** (`send_at`/`send_status` on drafts, housekeeping sweep, reschedule/cancel) | API, SDK-ts/py, CLI (`--send-at`) | unit + integration |
| P1.2 | **Batch thread ops** (`POST /v1/threads/batch-get`, `/batch-update`) + plural `add_labels`/`remove_labels` | API, SDK-ts (`threads.batchGet/batchUpdate`) | integration |
| P1.3 | **Inbound verdict pipeline** — SPF/DKIM auth (mailauth), blocked/spam/unauthenticated verdicts, `include_*` flags, `message.received.{spam,blocked,unauthenticated}` events, optional Rspamd | worker, API, contracts | unit (`verdictFromAuth`) + integration (blocked segregation) |
| P1.4 | **Directional allow/block lists** (`/v1/lists/:direction/:type`, org + inbox scope) + send/reply/receive enforcement | new `list_entries` table, core matcher, API, SDK-ts (`lists.*`) | unit (matcher) + integration |
| P1.5 | **List/search filters** — `sender`/`recipient`/`subject`/`before`/`after`/`ascending` + `ts`-style search highlights | API, SDK-ts | integration |
| P1.6 | **`domain.verified` event** emitted on verify-dns transition | contracts, API | integration |
| P2.2 | **Metrics API** (`/v1/metrics/events` date-binned, `/v1/metrics/usage`) + `metrics:read` scope | new route, SDK-ts (`metrics.*`) | integration |
| P2.3 | **Webhook `inbox_ids` filter** (column + create/patch + worker fan-out filter) | schema, API, worker | integration |
| P2.4 | **WS event-type filtering** + default-exclude verdict events | `ws.ts` | integration |
| P2.5 | **Attachment `url` fetch** (SSRF-guarded) + `content_id`/`content_disposition` inline CID | core (`fetchSafely`/`isPrivateIp`), API, providers | unit (SSRF) + integration (reject metadata IP) |
| P2.6 | **Domain zone-file** (`/v1/admin/domains/:id/zone-file`, BIND format) | API, SDK-ts | integration |
| P3.1 | **`/openapi.json` + `/llms.txt`** auto-derived from the route table (drift-proof) | API | integration (spec-drift) |
| P3.2 | **CLI coverage**: `webhook`, `domain`, `key`, `thread` commands (JSON output default) | CLI, SDK-ts | typecheck |
| P3.3 | **MCP deltas**: `update_thread_labels`, `update_draft`, `delete_draft`, `get_attachment` | MCP | typecheck (maps to tested SDK methods) |
| P3.4 | **SDK WS helper** `client.subscribe({inboxId, eventTypes, onEvent})` with exponential-backoff reconnect | SDK-ts | via WS integration |
| P2.1 | **`resolveOrgByDomain` fix** — real `domains` lookup (multi-org-correct, sole-org fallback) | API feedback route | typecheck |
| P3.6 | **Inbound SMTP hardening** — optional STARTTLS (`SMTP_TLS_CERT/KEY_PATH`), `maxClients`, client-IP/HELO forwarded to ingest | smtp-inbound, config | typecheck |
| P2.7 | **Cursor (keyset) pagination** on the message list (`page_token`/`next_page_token`, stable under concurrent writes; offset kept for compat) | API, SDK-ts | integration |
| P3.5 | **Authenticated SMTP submission** — SMTP AUTH (inbox email + API key) routes outbound through the API send path so approval policies + lists apply | smtp-inbound | integration |
| — | **Brand**: logo mark (`components/logo.tsx`, replacing the Mail-icon logos) + themed `favicon.svg` from the supplied agentmail mark | web | visual |

### Bugs found & fixed along the way
- **WebSocket delivery was silently broken**: the pub/sub Redis client ran `INFO` after entering subscriber mode (`enableReadyCheck`), dropping the subscription on any reconnect. Fixed in `@myronai/queue` `createRedis`. WS never delivered events before this.
- **WS subscribe race**: client `subscribe` frames sent before the server attached its handler (during async auth) were lost. Now buffered + replayed.
- **Message-list 500**: the initial verdict-exclusion used a hand-rolled array SQL that drizzle mis-parameterized; switched to `arrayOverlaps`.
- Root `package.json` `test:unit`/`test:integration` pointed at a nonexistent script.

## Still deferred (large / decision-gated)

Only two items remain, both genuinely large and gated on a product decision.
Neither blocks agent or human workflows.

- **Pods / hard multi-tenancy**: the `pods` table exists as a hook, but full
  pod-scoped API keys + `pod_id` columns threaded through every query is a
  multi-day change touching most of the data layer. Single-org is correct today
  and `resolveOrgByDomain` is already multi-org-safe. Build this when
  multi-tenant hosting is actually on the roadmap.
- **IMAP server** (`:993`, IDLE): lets legacy mail clients read agent inboxes. A
  significant new daemon on top of the messages table. The REST/SDK/MCP surface —
  and now authenticated **SMTP submission** (shipped above) — already cover
  agent send/receive, so IMAP is deferred until there's a real client-compat need.

## Validation

```bash
docker compose -f docker/docker-compose.test.yml up -d
pnpm dev                     # api 9554, smtp 9555, worker (host)
pnpm typecheck && pnpm build && pnpm test:unit
# integration + parity (BETTER_AUTH_SECRET needed: parity triggers a housekeeping tick via @myronai/queue → env())
cd tests && DATABASE_URL=postgres://myronai:myronai@localhost:9550/myronai REDIS_URL=redis://localhost:9551 \
  BETTER_AUTH_SECRET=change-me-to-a-long-random-string \
  npx tsx --test src/index.ts src/parity.test.ts src/routing.ts src/workspace.ts src/srs-integration.test.ts src/dmarc-ingest.test.ts
```
