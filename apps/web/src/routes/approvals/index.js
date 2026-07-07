import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock, Edit3, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatRelativeTime } from "@/lib/utils";
export const Route = createFileRoute("/approvals/")({
    component: ApprovalsView,
});
function ApprovalsView() {
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState(null);
    const { data } = useQuery({
        queryKey: ["approvals"],
        queryFn: () => api.get("/v1/approvals?status=pending"),
        refetchInterval: 10_000,
    });
    const drafts = useQuery({
        queryKey: ["drafts", "pending"],
        queryFn: () => Promise.all((data?.items ?? []).map((r) => r.draft_id ? api.get(`/v1/drafts/${r.draft_id}`).catch(() => null) : Promise.resolve(null))),
        enabled: !!data,
    });
    const draftMap = new Map((drafts.data ?? []).filter((d) => !!d).map((d) => [d.id, d]));
    const approveMutation = useMutation({
        mutationFn: ({ draftId, edits }) => api.post(`/v1/drafts/${draftId}/approve`, edits ?? {}),
        onSuccess: () => {
            toast.success("Approved and sent");
            queryClient.invalidateQueries({ queryKey: ["approvals"] });
        },
        onError: (err) => toast.error("Approval failed", { description: err instanceof Error ? err.message : undefined }),
    });
    const rejectMutation = useMutation({
        mutationFn: ({ draftId, reason }) => api.post(`/v1/drafts/${draftId}/reject`, reason ? { reason } : undefined),
        onSuccess: () => {
            toast.success("Rejected");
            queryClient.invalidateQueries({ queryKey: ["approvals"] });
        },
    });
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(CheckCircle2, { className: "size-4 text-warning" }), _jsx("h1", { className: "text-sm font-semibold", children: "Approvals" }), _jsxs(Badge, { variant: "warning", children: [data?.items.length ?? 0, " pending"] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsx("div", { className: "mx-auto max-w-3xl p-4", children: data?.items.length === 0 ? (_jsxs("div", { className: "flex flex-col items-center gap-2 py-20 text-center", children: [_jsx(CheckCircle2, { className: "size-8 text-success" }), _jsx("p", { className: "text-sm font-medium", children: "All caught up" }), _jsx("p", { className: "text-xs text-fg-subtle", children: "No agent actions waiting for approval." })] })) : (_jsx("ul", { className: "space-y-3", children: data?.items.map((req) => {
                            const draft = req.draft_id ? draftMap.get(req.draft_id) : null;
                            return (_jsxs("li", { className: "rounded-lg border border-border bg-bg-subtle p-3", children: [_jsxs("div", { className: "mb-2 flex items-center gap-2", children: [_jsx(Badge, { variant: "warning", children: "Pending" }), _jsx(Badge, { variant: "outline", children: req.action_type }), draft?.agent_id && _jsx(Badge, { variant: "accent", children: "Agent" }), _jsxs("span", { className: "ml-auto flex items-center gap-1 text-xxs text-fg-subtle", children: [_jsx(Clock, { className: "size-3" }), formatRelativeTime(req.created_at), req.expires_at && _jsxs("span", { children: ["\u00B7 expires ", formatRelativeTime(req.expires_at)] })] })] }), _jsxs("div", { className: "mb-2", children: [_jsx("div", { className: "text-sm font-medium", children: draft?.subject ?? req.payload.subject ?? "(no subject)" }), _jsxs("div", { className: "text-xs text-fg-subtle", children: ["to ", (draft?.to ?? req.payload.to ?? []).join(", ")] })] }), draft?.text && (_jsx("pre", { className: "mb-3 max-h-32 overflow-hidden whitespace-pre-wrap rounded-md border border-border bg-bg p-2 text-xs text-fg-muted", children: draft.text })), _jsxs("div", { className: "flex items-center gap-2", children: [_jsxs(Button, { size: "sm", onClick: () => approveMutation.mutate({ draftId: req.draft_id }), disabled: approveMutation.isPending, children: [_jsx(CheckCircle2, { className: "size-3.5" }), "Approve & send"] }), _jsxs(Button, { size: "sm", variant: "secondary", onClick: () => draft && setEditing(draft), children: [_jsx(Edit3, { className: "size-3.5" }), "Edit & send"] }), _jsxs(Button, { size: "sm", variant: "ghost", onClick: () => rejectMutation.mutate({ draftId: req.draft_id }), children: [_jsx(XCircle, { className: "size-3.5" }), "Reject"] })] })] }, req.id));
                        }) })) }) }), _jsx(EditDialog, { draft: editing, onClose: () => setEditing(null), onSave: async (edits) => {
                    if (!editing)
                        return;
                    await api.post(`/v1/drafts/${editing.id}/edit`, edits);
                    approveMutation.mutate({ draftId: editing.id });
                    setEditing(null);
                } })] }));
}
function EditDialog({ draft, onClose, onSave, }) {
    const [to, setTo] = useState("");
    const [subject, setSubject] = useState("");
    const [text, setText] = useState("");
    // sync when draft changes
    const key = draft?.id;
    if (draft && key && (to === "" || subject === "")) {
        // initialize once
        setTo(draft.to.join(", "));
        setSubject(draft.subject);
        setText(draft.text ?? "");
    }
    return (_jsx(Dialog, { open: !!draft, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { className: "max-w-2xl", children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "Edit before sending" }) }), draft && (_jsxs("div", { className: "space-y-2", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "To" }), _jsx(Input, { value: to, onChange: (e) => setTo(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Subject" }), _jsx(Input, { value: subject, onChange: (e) => setSubject(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Body" }), _jsx(Textarea, { value: text, onChange: (e) => setText(e.target.value), className: "min-h-48" })] }), _jsxs("div", { className: "flex justify-end gap-2 pt-2", children: [_jsx(Button, { variant: "ghost", size: "sm", onClick: onClose, children: "Cancel" }), _jsx(Button, { size: "sm", onClick: () => onSave({ to: to.split(",").map((s) => s.trim()), subject, text }), children: "Save & approve" })] })] }))] }) }));
}
