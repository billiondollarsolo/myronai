import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Plus, Trash2, UserPlus, Users as UsersIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
export const Route = createFileRoute("/admin/users")({
    component: UsersView,
});
function UsersView() {
    const queryClient = useQueryClient();
    const [creating, setCreating] = useState(false);
    const [inviting, setInviting] = useState(false);
    const { data } = useQuery({
        queryKey: ["admin-users"],
        queryFn: () => api.get("/v1/admin/users"),
    });
    const { data: agents } = useQuery({
        queryKey: ["agents"],
        queryFn: () => api.get("/v1/agents"),
    });
    const deleteMutation = useMutation({
        mutationFn: (id) => api.delete(`/v1/admin/users/${id}`),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["admin-users"] });
            toast.success("User deleted");
        },
    });
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(UsersIcon, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Users" }), _jsxs("div", { className: "ml-auto flex gap-2", children: [_jsxs(Button, { size: "sm", variant: "secondary", onClick: () => setInviting(true), children: [_jsx(Plus, { className: "size-3.5" }), "Invite link"] }), _jsxs(Button, { size: "sm", onClick: () => setCreating(true), children: [_jsx(UserPlus, { className: "size-3.5" }), "Add user"] })] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl p-4", children: [_jsxs("table", { className: "w-full text-sm", children: [_jsx("thead", { children: _jsxs("tr", { className: "border-b border-border text-left text-xs text-fg-subtle", children: [_jsx("th", { className: "pb-2 font-medium", children: "Name" }), _jsx("th", { className: "pb-2 font-medium", children: "Email" }), _jsx("th", { className: "pb-2 font-medium", children: "Role" }), _jsx("th", { className: "pb-2 font-medium", children: "Agent access" }), _jsx("th", { className: "pb-2" })] }) }), _jsx("tbody", { children: data?.items.map((u) => (_jsx(UserRow, { user: u, agents: agents?.items ?? [], onDelete: () => deleteMutation.mutate(u.id) }, u.id))) })] }), data?.items.length === 0 && _jsx("p", { className: "py-10 text-center text-sm text-fg-subtle", children: "No users" })] }) }), _jsx(CreateUserDialog, { open: creating, onClose: () => setCreating(false) }), _jsx(InviteDialog, { open: inviting, onClose: () => setInviting(false) })] }));
}
function UserRow({ user, agents, onDelete, }) {
    const queryClient = useQueryClient();
    const [assigning, setAssigning] = useState(false);
    const setRole = async (role) => {
        await api.patch(`/v1/admin/users/${user.id}`, { role });
        queryClient.invalidateQueries({ queryKey: ["admin-users"] });
        toast.success(`Role set to ${role}`);
    };
    return (_jsxs("tr", { className: "border-b border-border/50", children: [_jsx("td", { className: "py-2.5 font-medium", children: user.name ?? "—" }), _jsx("td", { className: "py-2.5 text-fg-muted", children: user.email }), _jsx("td", { className: "py-2.5", children: _jsxs("select", { className: "input h-7 w-28 text-xs", value: user.role, onChange: (e) => setRole(e.target.value), children: [_jsx("option", { value: "owner", children: "owner" }), _jsx("option", { value: "admin", children: "admin" }), _jsx("option", { value: "member", children: "member" })] }) }), _jsx("td", { className: "py-2.5", children: _jsxs("div", { className: "flex flex-wrap gap-1", children: [user.agent_roles.length === 0 && user.role === "member" && (_jsx("span", { className: "text-xs text-fg-subtle", children: "No agent access" })), (user.role === "admin" || user.role === "owner") && _jsx(Badge, { variant: "accent", children: "All agents" }), user.agent_roles.map((ar) => {
                            const agent = agents.find((a) => a.id === ar.agent_id);
                            return (_jsxs(Badge, { variant: "outline", className: "text-xxs", children: [_jsx(Bot, { className: "size-2.5" }), agent?.name ?? ar.agent_id.slice(0, 8), " \u00B7 ", ar.role] }, ar.agent_id));
                        }), user.role === "member" && (_jsx("button", { className: "text-xxs text-accent hover:underline", onClick: () => setAssigning(true), children: "+ assign" }))] }) }), _jsx("td", { className: "py-2.5 text-right", children: _jsx(Button, { variant: "ghost", size: "icon-sm", onClick: onDelete, children: _jsx(Trash2, { className: "size-3.5 text-danger" }) }) }), _jsx(AssignAgentDialog, { open: assigning, onClose: () => setAssigning(false), userId: user.id, agents: agents, existing: user.agent_roles.map((a) => a.agent_id) })] }));
}
function CreateUserDialog({ open, onClose }) {
    const queryClient = useQueryClient();
    const [email, setEmail] = useState("");
    const [name, setName] = useState("");
    const [password, setPassword] = useState("");
    const [role, setRole] = useState("member");
    const create = async () => {
        await api.post("/v1/admin/users", { email, name, password, role });
        toast.success("User created");
        queryClient.invalidateQueries({ queryKey: ["admin-users"] });
        onClose();
        setEmail("");
        setName("");
        setPassword("");
        setRole("member");
    };
    return (_jsx(Dialog, { open: open, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "Create user" }) }), _jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Name" }), _jsx(Input, { value: name, onChange: (e) => setName(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Email" }), _jsx(Input, { type: "email", value: email, onChange: (e) => setEmail(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Temporary password" }), _jsx(Input, { type: "password", value: password, onChange: (e) => setPassword(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Role" }), _jsxs("select", { className: "input", value: role, onChange: (e) => setRole(e.target.value), children: [_jsx("option", { value: "member", children: "member" }), _jsx("option", { value: "admin", children: "admin" }), _jsx("option", { value: "owner", children: "owner" })] })] }), _jsxs("div", { className: "flex justify-end gap-2 pt-2", children: [_jsx(Button, { variant: "ghost", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: create, disabled: !email || !name || password.length < 8, children: "Create" })] })] })] }) }));
}
function InviteDialog({ open, onClose }) {
    const [email, setEmail] = useState("");
    const [role, setRole] = useState("member");
    const [inviteUrl, setInviteUrl] = useState(null);
    const generate = async () => {
        const res = await api.post("/v1/admin/users/invite", { email, role });
        setInviteUrl(res.invite_url);
    };
    return (_jsx(Dialog, { open: open, onOpenChange: (o) => { if (!o) {
            onClose();
            setInviteUrl(null);
        } }, children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "Generate invite link" }) }), !inviteUrl ? (_jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Email" }), _jsx(Input, { type: "email", value: email, onChange: (e) => setEmail(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Role" }), _jsxs("select", { className: "input", value: role, onChange: (e) => setRole(e.target.value), children: [_jsx("option", { value: "member", children: "member" }), _jsx("option", { value: "admin", children: "admin" })] })] }), _jsxs("div", { className: "flex justify-end gap-2 pt-2", children: [_jsx(Button, { variant: "ghost", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: generate, disabled: !email, children: "Generate" })] })] })) : (_jsxs("div", { className: "space-y-3", children: [_jsx("p", { className: "text-sm text-fg-muted", children: "Share this link (valid 7 days):" }), _jsxs("div", { className: "flex items-center gap-2 rounded-md border border-border bg-bg p-2", children: [_jsx("code", { className: "flex-1 truncate text-xs", children: inviteUrl }), _jsx(Button, { variant: "ghost", size: "sm", onClick: () => { navigator.clipboard.writeText(inviteUrl); toast.success("Copied"); }, children: "Copy" })] }), _jsx(Button, { onClick: () => { onClose(); setInviteUrl(null); }, children: "Done" })] }))] }) }));
}
function AssignAgentDialog({ open, onClose, userId, agents, existing, }) {
    const queryClient = useQueryClient();
    const [selected, setSelected] = useState("");
    const [role, setRole] = useState("viewer");
    const assign = async () => {
        if (!selected)
            return;
        await api.post(`/v1/admin/users/${userId}/agent-roles`, { agent_id: selected, role });
        toast.success("Agent access granted");
        queryClient.invalidateQueries({ queryKey: ["admin-users"] });
        onClose();
        setSelected("");
    };
    const available = agents.filter((a) => !existing.includes(a.id));
    return (_jsx(Dialog, { open: open, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "Assign agent access" }) }), _jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Agent" }), _jsxs("select", { className: "input", value: selected, onChange: (e) => setSelected(e.target.value), children: [_jsx("option", { value: "", children: "Select agent\u2026" }), available.map((a) => _jsx("option", { value: a.id, children: a.name }, a.id))] })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Access level" }), _jsxs("select", { className: "input", value: role, onChange: (e) => setRole(e.target.value), children: [_jsx("option", { value: "viewer", children: "viewer \u2014 read-only" }), _jsx("option", { value: "approver", children: "approver \u2014 approve/reject drafts" }), _jsx("option", { value: "agent_admin", children: "agent_admin \u2014 full manage" })] })] }), _jsxs("div", { className: "flex justify-end gap-2 pt-2", children: [_jsx(Button, { variant: "ghost", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: assign, disabled: !selected, children: "Assign" })] })] })] }) }));
}
