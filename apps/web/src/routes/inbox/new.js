import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
export const Route = createFileRoute("/inbox/new")({
    component: NewInbox,
});
function NewInbox() {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [type, setType] = useState("shared");
    const [localPart, setLocalPart] = useState("");
    const [domainId, setDomainId] = useState("");
    const [displayName, setDisplayName] = useState("");
    const [forwarding, setForwarding] = useState("");
    const { data: domains } = useQuery({
        queryKey: ["domains"],
        queryFn: () => api.get("/v1/admin/domains"),
    });
    const createMutation = useMutation({
        mutationFn: () => api.post("/v1/inboxes", {
            local_part: localPart || undefined,
            domain_id: domainId || undefined,
            display_name: displayName || undefined,
            forwarding_to: forwarding ? forwarding.split(",").map((s) => s.trim()) : undefined,
        }),
        onSuccess: (inbox) => {
            toast.success(`Inbox created: ${inbox.email_address}`);
            queryClient.invalidateQueries({ queryKey: ["inboxes"] });
            navigate({ to: "/mail/$inboxId/$folder", params: { inboxId: inbox.id, folder: "inbox" } });
        },
        onError: (err) => toast.error("Failed to create inbox", { description: err instanceof Error ? err.message : undefined }),
    });
    return (_jsx("div", { className: "flex-1 overflow-auto p-6", children: _jsxs("div", { className: "mx-auto max-w-lg", children: [_jsx("h1", { className: "mb-4 text-lg font-semibold", children: "Create mailbox" }), _jsxs(Card, { children: [_jsx(CardHeader, { children: _jsx(CardTitle, { children: "New mailbox" }) }), _jsxs(CardContent, { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Type" }), _jsxs("select", { className: "input", value: type, onChange: (e) => setType(e.target.value), children: [_jsx("option", { value: "shared", children: "Shared (collaborative)" }), _jsx("option", { value: "personal", children: "Personal (your own)" }), _jsx("option", { value: "group", children: "Group (distribution list / shared inbox)" }), _jsx("option", { value: "agent", children: "Agent (for AI agent service accounts)" })] }), _jsxs("p", { className: "mt-1 text-xs text-fg-subtle", children: [type === "shared" && "Multiple users can read and reply from this mailbox.", type === "personal" && "A private mailbox just for you.", type === "group" && "Creates a group with distribution list or shared inbox. Configure members after creation.", type === "agent" && "A mailbox for an AI agent. An API key is auto-generated. Use Admin → Agents instead for full setup."] })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Domain" }), _jsxs("select", { className: "input", value: domainId, onChange: (e) => setDomainId(e.target.value), children: [_jsx("option", { value: "", children: "Default domain" }), domains?.items.map((d) => (_jsxs("option", { value: d.id, children: ["@", d.name] }, d.id)))] })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Local part (leave blank for random)" }), _jsx(Input, { placeholder: "e.g. support or alice", value: localPart, onChange: (e) => setLocalPart(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Display name (optional)" }), _jsx(Input, { value: displayName, onChange: (e) => setDisplayName(e.target.value) })] }), type !== "group" && (_jsxs("div", { children: [_jsx("label", { className: "label", children: "Forward to (comma-separated, optional)" }), _jsx(Input, { value: forwarding, onChange: (e) => setForwarding(e.target.value), placeholder: "alice@example.com, bob@example.com" })] })), _jsxs("div", { className: "flex justify-end gap-2 pt-2", children: [_jsx(Button, { variant: "ghost", onClick: () => navigate({ to: "/mail" }), children: "Cancel" }), _jsx(Button, { onClick: () => createMutation.mutate(), disabled: createMutation.isPending, children: "Create" })] })] })] })] }) }));
}
