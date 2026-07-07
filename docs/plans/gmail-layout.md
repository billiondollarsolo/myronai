# Plan: Gmail-style Mail Layout (full-width list + multi-select bulk actions)

**Status:** Phases 1–5 shipped.

**Phase 5 — shipped:** keyboard shortcuts (`x` select, `e` archive, `#` trash, `!` spam, `r`/`u` read-state, `s` star, `j`/`k` move focus) that suppress while typing in inputs/textareas/contenteditable; shift-click range selection with an anchor index; a visible focus indicator for the `j`/`k` row. All within `$folder.tsx`, no regression to selection/pagination/Outlet.
**Owner:** —
**Scope:** the web mail view (`apps/web`).

**Phase 4 (pagination) — shipped:** the list pages at 50 via the existing keyset `page_token`/`limit`; a forward-only token **stack** drives Prev/Next (keyset cursors only go forward, so Prev replays a remembered token, not a decrement) + a Refresh button + a `start–end of N` range label; the page token is in the query key; pagination and selection reset on folder/page change. The API's `total` COUNT was fixed to use a **cursor-free** where-clause (it had been shrinking ~50 per page). Known low: a folder whose count is an exact multiple of 50 exposes one phantom empty last page (inherent keyset trade-off). Restructure the reading layout to a full-width list with checkbox multi-select and a bulk-action toolbar, matching the reference screenshot. No API changes expected — the batch endpoint already exists.

---

## 1. Summary & goals

Today the mail view is a **three-column** layout: the 240px nav rail (`app-shell.tsx`), a fixed **320px** thread list, and a reader pane always beside it (`routes/mail/$inboxId/$folder.tsx`). The reference is Gmail's **single-pane** model: the nav rail, then a **full-width list** that uses the whole content area; opening a thread *replaces* the list (full-width reader), and rows have **checkbox multi-select** driving a **bulk-action toolbar** (archive, spam, delete, mark read, star).

**Goals**
- Full-width list (drop the 320px cap and the always-on side reader).
- Per-row checkbox + select-all; a toolbar that switches to bulk mode when ≥1 row is selected.
- Bulk actions: archive, trash/delete, mark spam, mark read/unread, star — using the existing `POST /v1/threads/batch-update`.
- A top toolbar with a `1–50 of N` range + prev/next (reusing the cursor pagination already shipped).

**Non-goals**
- An optional resizable reading-pane mode (Gmail has one; default is single-pane — add later if asked, YAGNI now).
- Changing the left nav rail (`app-shell.tsx`) — folders/mailbox tree stay as-is.
- New bulk semantics on the API (batch-update already covers it).

## 2. Current state

- `components/app-shell.tsx` — `w-60` nav rail + `<Outlet/>`. Unchanged by this plan.
- `routes/mail/$inboxId/$folder.tsx` — `FolderView`: a `w-80` list `<div>` + a reader `<div>` that renders the `$threadId` child via `<Outlet/>` (or "Select a conversation"). Rows are multi-line (sender / subject / snippet) with **hover-only** star/trash quick actions. `threadOpen` is derived from the pathname depth.
- `routes/mail/$inboxId/$folder/$threadId.tsx` — the thread reader (rendered into the Outlet).
- Data: `GET /v1/inboxes/:id/messages?folder=` returns `{ items: ThreadItem[] }` (no total count, no `has_attachments`). `PATCH /v1/threads/:id` toggles one thread; `POST /v1/threads/batch-update` (shipped, P1.2) patches many — verified body is **`ids`** (string[], max 200) + flat patch fields **`starred`/`archived`/`trashed`/`unread`/`add_label`** (note: `unread`, not `read`).
- **Landmine to preserve:** the `<Outlet>` was missing here once and no email could open. Any restructure MUST keep a rendered Outlet path for the thread route and be covered by E2E.

## 3. Design decisions

- **Single-pane, not side-by-side.** `threadOpen ? <ThreadOutlet/> (full width) : <List/> (full width)`. Simpler than a resizable split, matches the screenshot, and is a smaller diff than it sounds — the current file already branches on `threadOpen`.
- **Reuse `batch-update`.** Every bulk action maps to one `POST /v1/threads/batch-update` call. "Mark spam" = `add_labels: ["spam"]` (+ `archived: true` to pull it from inbox); this rides the existing verdict/label segregation. No new endpoint. (The per-message spam *feedback* ledger is a separate concern — [spam-protection.md](spam-protection.md) Phase 6.)
- **Checkbox vs row-click.** Row click opens the thread (navigates); the checkbox (and its hit area) toggles selection with `stopPropagation`. Shift-click extends a range (Gmail behavior) — nice-to-have, Phase 5.
- **Selection is local state.** A `Set<string>` of thread ids in `FolderView`, cleared on folder change and after a successful bulk action. No global store — YAGNI.

## 4. Phases

### Phase 1 — Full-width single-pane layout

**Reasoning.** The structural change everything else sits on. Swap the fixed `w-80` list + side reader for a full-width branch.

**Tasks**
- In `FolderView`, replace the two side-by-side `<div>`s with: `threadOpen ? <div className="flex flex-1 overflow-hidden"><Outlet/></div> : <div className="flex flex-1 flex-col overflow-hidden">{list}</div>`.
- Remove the `w-80 shrink-0 border-r` constraint; the list header + `ScrollArea` become full-width.
- Keep the `threadOpen` pathname derivation and the Outlet (regression guard).

**Definition of done**
- With no thread open, the list fills the whole content area (to the right of the nav rail).
- Clicking a row opens the thread full-width; the list is hidden; back returns to the full-width list.
- No "Select a conversation" empty pane (there's no side reader anymore).

**Testing & validation**
- E2E (extend `apps/web/e2e`): open a folder → list spans full width (assert the list container has no fixed width / is `flex-1`); click a row → thread visible, list not rendered; browser back → list visible again.

### Phase 2 — Gmail-style rows

**Reasoning.** A full-width row wants horizontal columns, not the stacked card. Match the screenshot: `[checkbox] [star] [sender] [subject — snippet …] [attachment?] [date]`, single line, truncating, unread in bold.

**Tasks**
- Rebuild the `<li>` as a grid/flex row: fixed-width checkbox + star cells, a `min-w-0 flex-1` subject/snippet cell (`subject` bold + `— snippet` muted, both truncated on one line), a right-aligned attachment icon (if `has_attachments`) + relative date.
- Unread: bold sender + subject, subtle unread dot or left accent.
- Hover shows quick actions on the right, overlaying the date (archive/trash/star) — keep the existing single-thread mutations.
- `has_attachments` isn't in `ThreadItem` today → add it to the list response, or drop the paperclip for v1 (note the cut).

**Definition of done**
- Rows render on one line, full width, truncating cleanly at any viewport ≥ the nav rail; unread styling matches; the row is clickable to open.

**Testing & validation**
- E2E: assert a known thread's row shows sender + subject text on one line; unread thread has bold styling; row click navigates.

### Phase 3 — Multi-select + bulk-action toolbar

**Reasoning.** The core ask. Selection state + a toolbar that flips to bulk mode, wired to `batch-update`.

**Tasks**
- Add `selected: Set<string>` state; a checkbox per row (`stopPropagation` so it doesn't navigate); a header checkbox for select-all / none (tri-state: none / some / all on page).
- A toolbar above the list. Default mode: folder title + pagination. Selection mode (≥1 selected): a count + action buttons — **Archive**, **Delete/Trash**, **Mark spam** (⚠ icon), **Mark read/unread**, **Star** — plus "Clear".
- A `batchMutation` → `POST /v1/threads/batch-update` with `{ ids: [...selected], ...patch }`. Map: Archive→`{archived:true}`, Trash→`{trashed:true}` (or `{trashed:false}` restore in Trash), Spam→`{add_labels:["spam"], archived:true}`, Read→`{unread:false}` / Unread→`{unread:true}`, Star→`{starred:true}`. Invalidate `["threads", inboxId]` + clear selection + toast on success (+ error toast on failure — the endpoint caps `ids` at 200).
- Selected rows get the blue highlight from the screenshot.

**Definition of done**
- Selecting rows shows the bulk toolbar with a live count; each action fires one batch-update, updates the list, clears selection, and shows a toast. Select-all toggles every row on the page.

**Testing & validation**
- Verify `batch-update` accepts `trashed`/`archived`/`starred`/`read`/`add_labels` (task 0 of this phase; adjust the contract if a field is missing).
- E2E: select two threads → click Archive → both leave the inbox list; select-all → Trash → list empties; assert one network call per bulk action (not N).
- Unit (pure helper): a `bulkPatch(action, folder)` mapping function → `{action → patch}` table, tested without the network.

### Phase 4 — Toolbar range + pagination

**Reasoning.** The screenshot shows `1–50 of 18,224` with prev/next. Cursor pagination already exists (P2.7); the range needs a page size and (for "of N") a total count.

**Tasks**
- Page the list at 50 with the existing `page_token`/`next_page_token`; prev/next buttons drive it (keep a small token stack for "prev").
- Range label `start–end of N`. `N` needs a count: add an optional `total` to the messages-list response (a `COUNT(*)` for the folder filter) — or ship `start–end` only and add `of N` when the count lands (note the cut).
- Refresh button (re-fetch), and a select-all-across-pages affordance can wait (Phase 5).

**Definition of done**
- The list is paged at 50 with working prev/next; the range label is correct; `of N` shows when the count is available.

**Testing & validation**
- E2E: a folder with > 50 threads shows page 1 of 50, next advances, prev returns; range label matches.

### Phase 5 — (optional) Keyboard + range-select

**Reasoning.** Gmail power-user parity. Deferred until the core lands.

**Tasks**
- Shortcuts: `x` toggle-select focused, `e` archive, `#` trash, `!` spam, `r`/`u` read-state, `s` star, `j/k` move focus. Reuse the command-palette key infra.
- Shift-click range selection; "Select all N conversations" banner when a page is fully selected.

**Definition of done / testing**
- Shortcuts act on the focused/selected rows; documented in the palette. E2E for the two or three most-used keys.

## 5. Rollout & risk

| Risk | Mitigation |
|---|---|
| Regress the "no Outlet → can't open email" bug | Keep the Outlet branch; E2E asserts a thread opens (already the guard from the last incident). |
| Checkbox click also navigates | `stopPropagation`/`preventDefault` on the checkbox; E2E covers select-without-navigate. |
| `batch-update` missing a field (read/labels) | Phase 3 task 0 verifies the contract before wiring; extend the endpoint if needed (small, additive). |
| Losing the side-by-side reader annoys some users | Reading-pane mode is a later opt-in (non-goal now); single-pane matches the requested reference. |
| Mobile/narrow width | Full-width single-pane is *more* responsive than 3-column; verify at the `mobile` preset. |

## 6. Sequencing

Phase 1 (layout) → Phase 2 (rows) → Phase 3 (multi-select + bulk) — this is the requested feature set and a shippable increment. Phase 4 (pagination range) and Phase 5 (keyboard) follow. Each phase keeps the E2E suite green and preserves the Outlet guard.
