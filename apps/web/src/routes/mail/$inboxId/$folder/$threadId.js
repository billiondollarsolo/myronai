import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute, useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/utils";
import { useState } from "react";
import { toast } from "sonner";
import { Send } from "lucide-react";
export const Route = createFileRoute("/mail/$inboxId/$folder/$threadId")({
    component: ThreadView,
});
function ThreadView() {
    const { inboxId, threadId } = useParams({ from: "/mail/$inboxId/$folder/$threadId" });
    const [reply, setReply] = useState("");
    const [showRaw, setShowRaw] = useState(false);
    const { data: thread } = useQuery({
        queryKey: ["thread", threadId],
        queryFn: () => api.get(`/v1/threads/${threadId}`),
        refetchInterval: 15_000,
    });
    const send = async (all) => {
        if (!reply.trim() || !thread)
            return;
        try {
            const original = thread.messages[thread.messages.length - 1];
            const path = all ? "reply-all" : "reply";
            await api.post(`/v1/messages/${original.id}/${path}`, { text: reply });
            setReply("");
            toast.success(all ? "Reply-all queued" : "Reply queued");
        }
        catch (err) {
            toast.error("Failed to send reply", { description: err instanceof Error ? err.message : undefined });
        }
    };
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("div", { className: "flex h-12 items-center justify-between border-b border-border px-4", children: [_jsx("h2", { className: "truncate text-sm font-semibold", children: thread?.subject ?? "…" }), _jsx(Button, { variant: "ghost", size: "sm", onClick: () => setShowRaw((v) => !v), children: showRaw ? "Clean" : "Raw" })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsx("div", { className: "mx-auto max-w-3xl p-4", children: thread?.messages.map((m) => (_jsxs("div", { className: "mb-6", children: [_jsxs("div", { className: "mb-2 flex items-center gap-2", children: [_jsx(Avatar, { className: "size-7", children: _jsx(AvatarFallback, { name: m.from }) }), _jsxs("div", { className: "flex flex-col", children: [_jsx("span", { className: "text-sm font-medium", children: m.from }), _jsxs("span", { className: "text-xxs text-fg-subtle", children: ["to ", m.to.join(", ")] })] }), _jsx("span", { className: "ml-auto text-xxs text-fg-subtle", children: formatRelativeTime(m.created_at) }), m.direction === "outbound" && _jsx(Badge, { variant: "accent", children: "Sent" })] }), _jsx("div", { className: "rounded-md border border-border bg-bg-subtle p-3", children: _jsx("pre", { className: "whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-fg-muted", children: (showRaw ? m.text_body : m.extracted_text) ?? m.text_body ?? "(no text body)" }) })] }, m.id))) }) }), _jsx("div", { className: "border-t border-border p-3", children: _jsxs("div", { className: "mx-auto max-w-3xl", children: [_jsx(Textarea, { placeholder: "Reply\u2026", value: reply, onChange: (e) => setReply(e.target.value), className: "min-h-16" }), _jsxs("div", { className: "mt-2 flex justify-end gap-2", children: [_jsx(Button, { size: "sm", variant: "ghost", onClick: () => send(true), disabled: !reply.trim(), children: "Reply all" }), _jsxs(Button, { size: "sm", onClick: () => send(false), disabled: !reply.trim(), children: [_jsx(Send, { className: "size-3.5" }), "Send reply"] })] })] }) })] }));
}
