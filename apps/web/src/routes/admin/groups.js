import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
export const Route = createFileRoute("/admin/groups")({
    component: GroupsAdminView,
});
function GroupsAdminView() {
    const queryClient = useQueryClient();
    const [creating, setCreating] = useState(false);
    const { data } = useQuery({
        queryKey: ["groups"],
        queryFn: () => api.get("/v1/admin/groups"),
    });
    const deleteMutation = useMutation({
        mutationFn: (id) => api.delete(`/v1/admin/groups/${id}`),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["groups"] });
            toast.success("Group deleted");
        },
    });
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(Users, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Mail Groups" }), _jsxs(Button, { size: "sm", className: "ml-auto", onClick: () => setCreating(true), children: [_jsx(Plus, { className: "size-3.5" }), " New group"] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl space-y-2 p-4", children: [data?.items.map((g) => (_jsx("div", { className: "rounded-lg border border-border bg-bg-subtle p-3", children: _jsxs("div", { className: "flex items-center gap-2", children: [_jsx("div", { className: "flex size-8 items-center justify-center rounded-md bg-bg-muted", children: _jsx(Users, { className: "size-4 text-warning" }) }), _jsxs("div", { className: "flex-1", children: [_jsx("div", { className: "text-sm font-medium", children: g.name }), _jsx("div", { className: "text-xs text-fg-subtle", children: g.email_address ?? "—" })] }), _jsx(Badge, { variant: g.distribution_mode === "forward" ? "outline" : "accent", children: g.distribution_mode }), _jsxs(Badge, { variant: "outline", children: [g.member_count, " members"] }), _jsx(Button, { variant: "ghost", size: "icon-sm", onClick: () => deleteMutation.mutate(g.id), children: _jsx(Trash2, { className: "size-3.5 text-danger" }) })] }) }, g.id))), data?.items.length === 0 && _jsx("p", { className: "py-10 text-center text-sm text-fg-subtle", children: "No groups yet" })] }) }), _jsx(CreateGroupDialog, { open: creating, onClose: () => setCreating(false) })] }));
}
function CreateGroupDialog({ open, onClose }) {
    const queryClient = useQueryClient();
    const [name, setName] = useState("");
    const [emailAddr, setEmailAddr] = useState("");
    const [mode, setMode] = useState("shared");
    const { data: domains } = useQuery({
        queryKey: ["domains"],
        queryFn: () => api.get("/v1/admin/domains"),
    });
    const { data: users } = useQuery({
        queryKey: ["admin-users"],
        queryFn: () => api.get("/v1/admin/users"),
    });
    const [selectedMembers, setSelectedMembers] = useState([]);
    const create = async () => {
        const defaultDomain = domains?.items?.find((d) => d)?.id;
        if (!defaultDomain || !name || !emailAddr)
            return;
        await api.post("/v1/admin/groups", {
            name,
            email_address: emailAddr,
            domain_id: defaultDomain,
            distribution_mode: mode,
            members: selectedMembers.map((uid) => ({ user_id: uid, role: "member" })),
        });
        toast.success("Group created");
        queryClient.invalidateQueries({ queryKey: ["groups"] });
        onClose();
        setName("");
        setEmailAddr("");
        setSelectedMembers([]);
    };
    const toggleMember = (uid) => setSelectedMembers((cur) => (cur.includes(uid) ? cur.filter((x) => x !== uid) : [...cur, uid]));
    return (_jsx(Dialog, { open: open, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { className: "max-w-lg", children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "Create mail group" }) }), _jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Group name" }), _jsx(Input, { value: name, onChange: (e) => setName(e.target.value), placeholder: "e.g. Support Team" })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Email address" }), _jsx(Input, { value: emailAddr, onChange: (e) => setEmailAddr(e.target.value), placeholder: "team@mail.example.com" })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Distribution mode" }), _jsxs("select", { className: "input", value: mode, onChange: (e) => setMode(e.target.value), children: [_jsx("option", { value: "shared", children: "Shared \u2014 collaborative inbox" }), _jsx("option", { value: "forward", children: "Forward \u2014 copies to each member's mailbox" }), _jsx("option", { value: "both", children: "Both \u2014 shared inbox + forward copies" })] })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Members" }), _jsxs("div", { className: "max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2", children: [users?.items.map((u) => (_jsxs("label", { className: "flex items-center gap-2 text-xs", children: [_jsx("input", { type: "checkbox", checked: selectedMembers.includes(u.id), onChange: () => toggleMember(u.id), className: "accent-accent" }), _jsx("span", { children: u.name ?? u.email }), _jsx("span", { className: "text-fg-subtle", children: u.email })] }, u.id))), users?.items.length === 0 && _jsx("span", { className: "text-xs text-fg-subtle", children: "No users available" })] })] }), _jsxs("div", { className: "flex justify-end gap-2 pt-2", children: [_jsx(Button, { variant: "ghost", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: create, disabled: !name || !emailAddr, children: "Create" })] })] })] }) }));
}
