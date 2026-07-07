import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { formatRelativeTime } from "@/lib/utils";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ArrowLeft, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
export const Route = createFileRoute("/mail/$inboxId/$folder")({
    component: FolderView,
});
const FOLDER_LABELS = {
    inbox: "Inbox",
    sent: "Sent",
    drafts: "Drafts",
    starred: "Starred",
    trash: "Trash",
};
function FolderView() {
    const { inboxId, folder } = Route.useParams();
    const queryClient = useQueryClient();
    const { data: inbox } = useQuery({
        queryKey: ["inbox", inboxId],
        queryFn: () => api.get(`/v1/inboxes/${inboxId}`),
    });
    // For drafts folder, fetch drafts instead of threads
    const isDrafts = folder === "drafts";
    const { data: threads } = useQuery({
        queryKey: ["threads", inboxId, folder],
        queryFn: () => api.get(`/v1/inboxes/${inboxId}/messages?folder=${folder}`),
        refetchInterval: 15_000,
        enabled: !isDrafts,
    });
    const { data: drafts } = useQuery({
        queryKey: ["drafts", inboxId],
        queryFn: () => api.get(`/v1/inboxes/${inboxId}/drafts`),
        refetchInterval: 15_000,
        enabled: isDrafts,
    });
    const toggleMutation = useMutation({
        mutationFn: ({ threadId, patch }) => api.patch(`/v1/threads/${threadId}`, patch),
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
    return (_jsxs("div", { className: "flex flex-1 overflow-hidden", children: [_jsxs("div", { className: "flex w-80 shrink-0 flex-col border-r border-border", children: [_jsxs("div", { className: "flex h-12 items-center gap-2 border-b border-border px-3", children: [_jsxs("div", { className: "flex min-w-0 flex-col", children: [_jsx("span", { className: "truncate text-sm font-semibold", children: FOLDER_LABELS[folder] ?? folder }), _jsx("span", { className: "truncate text-xs text-fg-subtle", children: inbox?.display_name ?? inbox?.email_address ?? "…" })] }), inbox?.type === "agent" && _jsx(Badge, { variant: "accent", children: "Agent" })] }), _jsx(ScrollArea, { className: "flex-1", children: items.length === 0 ? (_jsx("div", { className: "p-8 text-center text-sm text-fg-subtle", children: isDrafts ? "No drafts" : "No messages" })) : (_jsx("ul", { children: items.map((t) => (_jsxs("li", { className: "group relative border-b border-border", children: [_jsxs(Link, { to: "/mail/$inboxId/$folder/$threadId", params: { inboxId, folder, threadId: t.id }, className: "block px-3 py-2.5 transition-colors hover:bg-bg-subtle", children: [_jsxs("div", { className: "flex items-center justify-between gap-2", children: [_jsx("span", { className: `truncate text-sm ${t.unread ? "font-semibold text-fg" : "text-fg-muted"}`, children: t.participants[0] ?? "unknown" }), _jsxs("div", { className: "flex items-center gap-1", children: [t.starred && _jsx(Star, { className: "size-3 fill-warning text-warning" }), _jsx("span", { className: "shrink-0 text-xxs text-fg-subtle", children: formatRelativeTime(t.last_message_at) })] })] }), _jsx("div", { className: `truncate text-sm ${t.unread ? "text-fg" : "text-fg-muted"}`, children: t.subject || "(no subject)" }), t.snippet && _jsx("div", { className: "truncate text-xs text-fg-subtle", children: t.snippet }), _jsxs("div", { className: "mt-1 flex items-center gap-1", children: [t.unread && _jsx("span", { className: "size-1.5 rounded-full bg-accent" }), t.message_count > 1 && _jsxs("span", { className: "text-xxs text-fg-subtle", children: [t.message_count, " msgs"] })] })] }), !isDrafts && (_jsxs("div", { className: "absolute right-2 top-2 hidden gap-0.5 group-hover:flex", children: [_jsx(Button, { variant: "ghost", size: "icon-sm", className: "size-6 bg-bg-subtle", onClick: (e) => {
                                                    e.preventDefault();
                                                    toggleMutation.mutate({ threadId: t.id, patch: { starred: !t.starred } });
                                                    toast.success(t.starred ? "Unstarred" : "Starred");
                                                }, children: _jsx(Star, { className: `size-3 ${t.starred ? "fill-warning text-warning" : ""}` }) }), folder !== "trash" ? (_jsx(Button, { variant: "ghost", size: "icon-sm", className: "size-6 bg-bg-subtle", onClick: (e) => {
                                                    e.preventDefault();
                                                    toggleMutation.mutate({ threadId: t.id, patch: { trashed: true } });
                                                    toast.success("Moved to trash");
                                                }, children: _jsx(Trash2, { className: "size-3" }) })) : (_jsx(Button, { variant: "ghost", size: "icon-sm", className: "size-6 bg-bg-subtle", onClick: (e) => {
                                                    e.preventDefault();
                                                    toggleMutation.mutate({ threadId: t.id, patch: { trashed: false } });
                                                    toast.success("Restored");
                                                }, children: _jsx(ArrowLeft, { className: "size-3" }) }))] }))] }, t.id))) })) })] }), _jsx("div", { className: "flex flex-1 items-center justify-center text-sm text-fg-subtle", children: _jsxs("div", { className: "flex flex-col items-center gap-2", children: [_jsx(ArrowLeft, { className: "size-4" }), "Select a conversation"] }) })] }));
}
