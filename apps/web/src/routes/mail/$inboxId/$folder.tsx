import { createFileRoute, Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatRelativeTime } from "@/lib/utils";
import { api } from "@/lib/api";
import { bulkPatch, type BulkAction, type BulkPatch } from "@/lib/mail-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ArrowLeft, Archive, ChevronLeft, ChevronRight, MailOpen, Mail, RefreshCw, ShieldAlert, ShieldCheck, Star, Trash2, X } from "lucide-react";
import { toast } from "sonner";

const PAGE_SIZE = 50;

export const Route = createFileRoute("/mail/$inboxId/$folder")({
  component: FolderView,
});

interface ThreadItem {
  id: string;
  subject: string;
  snippet: string | null;
  last_message_at: string;
  participants: string[];
  unread: boolean;
  message_count: number;
  starred: boolean;
  archived: boolean;
  trashed: boolean;
  // ponytail: no has_attachments on the list response (per contract), so no paperclip column.
}

interface DraftItem {
  id: string;
  subject: string;
  to: string[];
  text: string | null;
  state: string;
  created_at: string;
}

const FOLDER_LABELS: Record<string, string> = {
  inbox: "Inbox",
  sent: "Sent",
  drafts: "Drafts",
  starred: "Starred",
  spam: "Spam",
  trash: "Trash",
};

function FolderView() {
  const { inboxId, folder } = Route.useParams();
  const queryClient = useQueryClient();
  // A thread is open when the URL has a $threadId segment beyond /mail/:inbox/:folder.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const threadOpen = pathname.split("/").filter(Boolean).length > 3;

  const { data: inbox } = useQuery({
    queryKey: ["inbox", inboxId],
    queryFn: () => api.get<{ id: string; email_address: string; display_name: string | null; type: string }>(`/v1/inboxes/${inboxId}`),
  });

  // For drafts folder, fetch drafts instead of threads
  const isDrafts = folder === "drafts";

  // ── Keyset pagination (Phase 4) ──────────────────────────────────────────
  // Keyset cursors only go forward, so "prev" is served from a stack of the
  // tokens we used to reach each visited page. `tokenStack[i]` is the
  // page_token for page i (index 0 = page 1 = null cursor).
  const [tokenStack, setTokenStack] = useState<(string | null)[]>([null]);
  const pageIndex = tokenStack.length - 1;
  const pageToken = tokenStack[pageIndex] ?? null;
  // Reset pagination when the folder/inbox changes.
  useEffect(() => setTokenStack([null]), [folder, inboxId]);

  const { data: threads } = useQuery({
    queryKey: ["threads", inboxId, folder, pageToken],
    queryFn: () =>
      api.get<{ items: ThreadItem[]; total: number; next_page_token: string | null }>(
        `/v1/inboxes/${inboxId}/messages?folder=${folder}&limit=${PAGE_SIZE}${
          pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ""
        }`,
      ),
    refetchInterval: 15_000,
    enabled: !isDrafts,
  });

  const total = threads?.total ?? 0;
  const nextPageToken = threads?.next_page_token ?? null;
  const rangeStart = total === 0 ? 0 : pageIndex * PAGE_SIZE + 1;
  const rangeEnd = pageIndex * PAGE_SIZE + (threads?.items.length ?? 0);

  const goNext = () => {
    if (!nextPageToken) return;
    setTokenStack((prev) => [...prev, nextPageToken]);
  };
  const goPrev = () => setTokenStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["threads", inboxId, folder, pageToken] });

  const { data: drafts } = useQuery({
    queryKey: ["drafts", inboxId],
    queryFn: () => api.get<{ items: DraftItem[] }>(`/v1/inboxes/${inboxId}/drafts`),
    refetchInterval: 15_000,
    enabled: isDrafts,
  });

  const toggleMutation = useMutation({
    mutationFn: ({ threadId, patch }: { threadId: string; patch: Record<string, boolean> }) =>
      api.patch(`/v1/threads/${threadId}`, patch),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["threads", inboxId] });
    },
  });

  const items = isDrafts
    ? (drafts?.items ?? []).map((d) => ({
        id: d.id,
        subject: d.subject,
        snippet: d.text?.slice(0, 100) ?? null,
        last_message_at: d.created_at,
        participants: d.to,
        unread: false,
        message_count: 1,
        starred: false,
        archived: false,
        trashed: false,
      }))
    : (threads?.items ?? []);

  // ── multi-select state (Phase 3) ──────────────────────────────────────────
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Shift-click range anchor (Phase 5) + j/k keyboard focus row (Phase 5).
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // Clear selection + range anchor + focus whenever the folder/inbox changes OR
  // the page changes — all of it is per-page and must not leak across pages.
  useEffect(() => {
    setSelected(new Set());
    setLastClickedId(null);
    setFocusedId(null);
  }, [folder, inboxId, pageToken]);

  const itemIds = useMemo(() => items.map((t) => t.id), [items]);
  // Only count selections still visible in the current list — the list
  // auto-refetches, so a previously-selected thread can drop out of the folder.
  // Deriving from the intersection keeps the count/bulk-ids honest without
  // eagerly pruning `selected` on every refetch.
  const selectedVisibleIds = useMemo(() => itemIds.filter((id) => selected.has(id)), [itemIds, selected]);
  const selectedCount = selectedVisibleIds.length;
  const allSelected = itemIds.length > 0 && selectedCount === itemIds.length;
  const someSelected = selectedCount > 0 && !allSelected;

  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Membership-based (not size-based): clear only when every visible row is
  // already selected, otherwise select all visible rows.
  const toggleAll = () =>
    setSelected((prev) =>
      itemIds.length > 0 && itemIds.every((id) => prev.has(id)) ? new Set() : new Set(itemIds),
    );

  // Shift-click range select (Phase 5): select the contiguous range between the
  // last-clicked anchor and this row. Falls back to a plain toggle when the
  // anchor is missing or off the current page (e.g. after paginating).
  const selectRange = (id: string) => {
    const anchorIdx = lastClickedId ? itemIds.indexOf(lastClickedId) : -1;
    const targetIdx = itemIds.indexOf(id);
    if (anchorIdx < 0 || targetIdx < 0) {
      toggleOne(id);
      return;
    }
    const [start, end] = anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
    const range = itemIds.slice(start, end + 1);
    setSelected((prev) => new Set([...prev, ...range]));
  };

  // Row-checkbox click: shift extends a range, plain click toggles one. Runs in
  // onClick (not onChange) so shift-state is available; onChange is a no-op.
  const onCheckboxClick = (id: string, shiftKey: boolean) => {
    if (shiftKey) selectRange(id);
    else toggleOne(id);
    setLastClickedId(id);
  };

  const batchMutation = useMutation({
    // Contract: POST /v1/threads/batch-update takes `ids` + flat patch fields
    // (starred/archived/trashed/unread/add_labels), returns { updated, count }.
    mutationFn: ({ ids, patch }: { ids: string[]; patch: BulkPatch }) =>
      api.post<{ updated: string[]; count: number }>(`/v1/threads/batch-update`, { ids, ...patch }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["threads", inboxId] });
      setSelected(new Set());
    },
  });

  const runBulk = (action: BulkAction, successMsg: string) => {
    const ids = selectedVisibleIds;
    if (ids.length === 0) return;
    batchMutation.mutate(
      { ids, patch: bulkPatch(action, folder) },
      {
        onSuccess: () => toast.success(`${successMsg} (${ids.length})`),
        onError: () => toast.error("Bulk action failed — please retry"),
      },
    );
  };

  // ── Keyboard shortcuts (Phase 5) ─────────────────────────────────────────
  // Gmail power-user keys. Only active on the list (not the reader / drafts /
  // when typing in a field or a dialog like the command palette is open).
  // `x` toggles the focused row; `j`/`k` move focus; letters run bulk actions
  // on the current selection. Refs keep the handler identity stable so we don't
  // re-bind the window listener on every selection change.
  const kbRef = useRef({
    items,
    itemIds,
    focusedId,
    selectedCount,
    folder,
    toggleOne,
    setFocusedId,
    setLastClickedId,
    runBulk,
    setSelected,
  });
  kbRef.current = {
    items,
    itemIds,
    focusedId,
    selectedCount,
    folder,
    toggleOne,
    setFocusedId,
    setLastClickedId,
    runBulk,
    setSelected,
  };

  const kbActive = !isDrafts && !threadOpen;
  useEffect(() => {
    if (!kbActive) return;
    const handler = (e: KeyboardEvent) => {
      // Never hijack typing or modifier combos (Cmd+K palette, browser shortcuts).
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement ||
        el?.isContentEditable
      )
        return;
      // Don't fire while a dialog (command palette, compose) is open.
      if (document.querySelector('[role="dialog"]')) return;

      const s = kbRef.current;
      const ids = s.itemIds;
      if (ids.length === 0) return;
      const focusIdx = s.focusedId ? ids.indexOf(s.focusedId) : -1;

      const move = (delta: number) => {
        e.preventDefault();
        const next = focusIdx < 0 ? (delta > 0 ? 0 : ids.length - 1) : focusIdx + delta;
        const clamped = Math.max(0, Math.min(ids.length - 1, next));
        s.setFocusedId(ids[clamped]);
      };

      const hasSelection = s.selectedCount > 0;
      switch (e.key) {
        case "j":
          move(1);
          break;
        case "k":
          move(-1);
          break;
        case "x": {
          if (!s.focusedId) return;
          e.preventDefault();
          s.toggleOne(s.focusedId);
          s.setLastClickedId(s.focusedId);
          break;
        }
        case "e":
          if (hasSelection) {
            e.preventDefault();
            s.runBulk("archive", "Archived");
          }
          break;
        case "#":
          if (hasSelection) {
            e.preventDefault();
            s.runBulk("trash", s.folder === "trash" ? "Restored" : "Moved to trash");
          }
          break;
        case "!":
          if (hasSelection) {
            e.preventDefault();
            s.runBulk("spam", "Marked as spam");
          }
          break;
        case "r":
          if (hasSelection) {
            e.preventDefault();
            s.runBulk("read", "Marked read");
          }
          break;
        case "u":
          if (hasSelection) {
            e.preventDefault();
            s.runBulk("unread", "Marked unread");
          }
          break;
        case "s":
          if (hasSelection) {
            e.preventDefault();
            s.runBulk("star", "Starred");
          }
          break;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [kbActive]);

  return (
    <div className="flex flex-1 overflow-hidden">
      {threadOpen ? (
        // Full-width reader: renders the $threadId child route via Outlet.
        // (Preserve this branch — the missing-Outlet bug once broke opening email.)
        <Outlet />
      ) : (
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* Toolbar: folder title + select-all, flips to bulk actions when rows are selected. */}
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
            {!isDrafts && (
              <input
                type="checkbox"
                aria-label="Select all"
                className="size-4 shrink-0 cursor-pointer accent-accent"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected;
                }}
                onChange={toggleAll}
              />
            )}
            {selectedCount > 0 ? (
              <BulkToolbar
                count={selectedCount}
                folder={folder}
                pending={batchMutation.isPending}
                onArchive={() => runBulk("archive", "Archived")}
                onTrash={() =>
                  runBulk("trash", folder === "trash" ? "Restored" : "Moved to trash")
                }
                onSpam={() => runBulk("spam", "Marked as spam")}
                onUnspam={() => runBulk("unspam", "Marked not spam")}
                onRead={() => runBulk("read", "Marked read")}
                onUnread={() => runBulk("unread", "Marked unread")}
                onStar={() => runBulk("star", "Starred")}
                onClear={() => setSelected(new Set())}
              />
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="truncate text-sm font-semibold">
                  {FOLDER_LABELS[folder] ?? folder}
                </span>
                <span className="truncate text-xs text-fg-subtle">
                  {inbox?.display_name ?? inbox?.email_address ?? "…"}
                </span>
                {inbox?.type === "agent" && <Badge variant="accent">Agent</Badge>}
                {!isDrafts && (
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <span className="text-xs tabular-nums text-fg-subtle">
                      {rangeStart}-{rangeEnd} of {total}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Previous page"
                      disabled={pageIndex === 0}
                      onClick={goPrev}
                    >
                      <ChevronLeft className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Next page"
                      disabled={!nextPageToken}
                      onClick={goNext}
                    >
                      <ChevronRight className="size-4" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label="Refresh" onClick={refresh}>
                      <RefreshCw className="size-4" />
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          <ScrollArea className="flex-1">
            {items.length === 0 ? (
              <div className="p-8 text-center text-sm text-fg-subtle">
                {isDrafts ? "No drafts" : "No messages"}
              </div>
            ) : (
              <ul>
                {items.map((t) => {
                  const isSelected = selected.has(t.id);
                  const isFocused = focusedId === t.id;
                  return (
                    <li
                      key={t.id}
                      ref={
                        isFocused
                          ? (el) => el?.scrollIntoView({ block: "nearest" })
                          : undefined
                      }
                      className={`group relative border-b border-border ${
                        isSelected ? "bg-accent/10" : ""
                      } ${isFocused ? "ring-2 ring-inset ring-accent" : ""}`}
                    >
                      <Link
                        to="/mail/$inboxId/$folder/$threadId"
                        params={{ inboxId, folder, threadId: t.id }}
                        className={`flex items-center gap-2 px-3 py-2 transition-colors hover:bg-bg-subtle ${
                          isSelected ? "hover:bg-accent/10" : ""
                        }`}
                      >
                        {/* Checkbox — toggles selection, must NOT navigate. */}
                        {!isDrafts && (
                          <input
                            type="checkbox"
                            aria-label={`Select ${t.subject || "conversation"}`}
                            className="size-4 shrink-0 cursor-pointer accent-accent"
                            checked={isSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              // Range/toggle handled here so we can read e.shiftKey;
                              // preventDefault keeps the browser from also toggling
                              // (which would fire onChange and double-flip).
                              e.preventDefault();
                              onCheckboxClick(t.id, e.shiftKey);
                            }}
                            onChange={(e) => e.stopPropagation()}
                          />
                        )}
                        {/* Star toggle (single-thread mutation). */}
                        {!isDrafts && (
                          <button
                            type="button"
                            aria-label={t.starred ? "Unstar" : "Star"}
                            className="shrink-0 text-fg-subtle hover:text-warning"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              toggleMutation.mutate({ threadId: t.id, patch: { starred: !t.starred } });
                              toast.success(t.starred ? "Unstarred" : "Starred");
                            }}
                          >
                            <Star className={`size-3.5 ${t.starred ? "fill-warning text-warning" : ""}`} />
                          </button>
                        )}
                        {/* Sender */}
                        <span
                          className={`w-40 shrink-0 truncate text-sm ${
                            t.unread ? "font-semibold text-fg" : "text-fg-muted"
                          }`}
                        >
                          {t.participants[0] ?? "unknown"}
                        </span>
                        {/* Subject — snippet (truncated, one line) */}
                        <span className="min-w-0 flex-1 truncate text-sm">
                          <span className={t.unread ? "font-semibold text-fg" : "text-fg-muted"}>
                            {t.subject || "(no subject)"}
                          </span>
                          {t.snippet && (
                            <span className="text-fg-subtle"> — {t.snippet}</span>
                          )}
                        </span>
                        {/* Relative date (hidden under hover quick-actions) */}
                        <span className="shrink-0 text-xxs text-fg-subtle group-hover:invisible">
                          {formatRelativeTime(t.last_message_at)}
                        </span>
                      </Link>

                      {/* Quick actions (hover) — overlay the date. */}
                      {!isDrafts && (
                        <div className="absolute right-2 top-1/2 hidden -translate-y-1/2 gap-0.5 group-hover:flex">
                          {folder !== "trash" ? (
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="size-6 bg-bg-subtle"
                              aria-label="Archive"
                              onClick={(e) => {
                                e.preventDefault();
                                toggleMutation.mutate({ threadId: t.id, patch: { archived: true } });
                                toast.success("Archived");
                              }}
                            >
                              <Archive className="size-3" />
                            </Button>
                          ) : null}
                          {folder !== "trash" ? (
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="size-6 bg-bg-subtle"
                              aria-label="Move to trash"
                              onClick={(e) => {
                                e.preventDefault();
                                toggleMutation.mutate({ threadId: t.id, patch: { trashed: true } });
                                toast.success("Moved to trash");
                              }}
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="size-6 bg-bg-subtle"
                              aria-label="Restore"
                              onClick={(e) => {
                                e.preventDefault();
                                toggleMutation.mutate({ threadId: t.id, patch: { trashed: false } });
                                toast.success("Restored");
                              }}
                            >
                              <ArrowLeft className="size-3" />
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </ScrollArea>
        </div>
      )}
    </div>
  );
}

function BulkToolbar(props: {
  count: number;
  folder: string;
  pending: boolean;
  onArchive: () => void;
  onTrash: () => void;
  onSpam: () => void;
  onUnspam: () => void;
  onRead: () => void;
  onUnread: () => void;
  onStar: () => void;
  onClear: () => void;
}) {
  const isTrash = props.folder === "trash";
  const isSpam = props.folder === "spam";
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <span className="mr-1 shrink-0 text-sm font-semibold">{props.count} selected</span>
      <Button variant="ghost" size="icon-sm" aria-label="Archive" disabled={props.pending} onClick={props.onArchive}>
        <Archive className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={isTrash ? "Restore" : "Delete"}
        disabled={props.pending}
        onClick={props.onTrash}
      >
        {isTrash ? <ArrowLeft className="size-4" /> : <Trash2 className="size-4" />}
      </Button>
      {isSpam ? (
        <Button variant="ghost" size="icon-sm" aria-label="Not spam" disabled={props.pending} onClick={props.onUnspam}>
          <ShieldCheck className="size-4" />
        </Button>
      ) : (
        <Button variant="ghost" size="icon-sm" aria-label="Mark spam" disabled={props.pending} onClick={props.onSpam}>
          <ShieldAlert className="size-4" />
        </Button>
      )}
      <Button variant="ghost" size="icon-sm" aria-label="Mark read" disabled={props.pending} onClick={props.onRead}>
        <MailOpen className="size-4" />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="Mark unread" disabled={props.pending} onClick={props.onUnread}>
        <Mail className="size-4" />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="Star" disabled={props.pending} onClick={props.onStar}>
        <Star className="size-4" />
      </Button>
      <Button variant="ghost" size="sm" className="ml-auto shrink-0" onClick={props.onClear}>
        <X className="size-3.5" />
        Clear
      </Button>
    </div>
  );
}
