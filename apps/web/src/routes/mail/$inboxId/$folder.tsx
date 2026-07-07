import { createFileRoute, Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { formatRelativeTime } from "@/lib/utils";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ArrowLeft, Archive, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";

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

  const { data: threads } = useQuery({
    queryKey: ["threads", inboxId, folder],
    queryFn: () => api.get<{ items: ThreadItem[] }>(`/v1/inboxes/${inboxId}/messages?folder=${folder}`),
    refetchInterval: 15_000,
    enabled: !isDrafts,
  });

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

  return (
    <div className="flex flex-1 overflow-hidden">
      {/* Thread/message list */}
      <div className="flex w-80 shrink-0 flex-col border-r border-border">
        <div className="flex h-12 items-center gap-2 border-b border-border px-3">
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-semibold">
              {FOLDER_LABELS[folder] ?? folder}
            </span>
            <span className="truncate text-xs text-fg-subtle">
              {inbox?.display_name ?? inbox?.email_address ?? "…"}
            </span>
          </div>
          {inbox?.type === "agent" && <Badge variant="accent">Agent</Badge>}
        </div>
        <ScrollArea className="flex-1">
          {items.length === 0 ? (
            <div className="p-8 text-center text-sm text-fg-subtle">
              {isDrafts ? "No drafts" : "No messages"}
            </div>
          ) : (
            <ul>
              {items.map((t) => (
                <li key={t.id} className="group relative border-b border-border">
                  <Link
                    to="/mail/$inboxId/$folder/$threadId"
                    params={{ inboxId, folder, threadId: t.id }}
                    className="block px-3 py-2.5 transition-colors hover:bg-bg-subtle"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`truncate text-sm ${t.unread ? "font-semibold text-fg" : "text-fg-muted"}`}>
                        {t.participants[0] ?? "unknown"}
                      </span>
                      <div className="flex items-center gap-1">
                        {t.starred && <Star className="size-3 fill-warning text-warning" />}
                        <span className="shrink-0 text-xxs text-fg-subtle">{formatRelativeTime(t.last_message_at)}</span>
                      </div>
                    </div>
                    <div className={`truncate text-sm ${t.unread ? "text-fg" : "text-fg-muted"}`}>
                      {t.subject || "(no subject)"}
                    </div>
                    {t.snippet && <div className="truncate text-xs text-fg-subtle">{t.snippet}</div>}
                    <div className="mt-1 flex items-center gap-1">
                      {t.unread && <span className="size-1.5 rounded-full bg-accent" />}
                      {t.message_count > 1 && <span className="text-xxs text-fg-subtle">{t.message_count} msgs</span>}
                    </div>
                  </Link>
                  {/* Quick actions (hover) */}
                  {!isDrafts && (
                    <div className="absolute right-2 top-2 hidden gap-0.5 group-hover:flex">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="size-6 bg-bg-subtle"
                        onClick={(e) => {
                          e.preventDefault();
                          toggleMutation.mutate({ threadId: t.id, patch: { starred: !t.starred } });
                          toast.success(t.starred ? "Unstarred" : "Starred");
                        }}
                      >
                        <Star className={`size-3 ${t.starred ? "fill-warning text-warning" : ""}`} />
                      </Button>
                      {folder !== "trash" ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="size-6 bg-bg-subtle"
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
              ))}
            </ul>
          )}
        </ScrollArea>
      </div>

      {/* Reader pane: renders the selected thread ($threadId child route) via
          Outlet, or the empty state when no thread is open. */}
      <div className="flex flex-1 overflow-hidden">
        {threadOpen ? (
          <Outlet />
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-fg-subtle">
            <div className="flex flex-col items-center gap-2">
              <ArrowLeft className="size-4" />
              Select a conversation
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
