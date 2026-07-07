import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Admin views for audit log, API keys, webhooks, policies, billing, suppressions. */
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Ban, FileBarChart, KeyRound, Plus, Receipt, ScrollText, Settings, Shield, ToggleLeft, ToggleRight, Webhook } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
export function AuditView() {
    const [tab, setTab] = useState("admin_auth");
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(ScrollText, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Audit Log" }), _jsxs("div", { className: "ml-auto flex gap-1", children: [_jsx("button", { className: cn("rounded-md px-3 py-1 text-xs font-medium transition-colors", tab === "admin_auth" ? "bg-bg-muted text-fg" : "text-fg-subtle hover:text-fg"), onClick: () => setTab("admin_auth"), children: "Admin & Auth" }), _jsx("button", { className: cn("rounded-md px-3 py-1 text-xs font-medium transition-colors", tab === "message_api" ? "bg-bg-muted text-fg" : "text-fg-subtle hover:text-fg"), onClick: () => setTab("message_api"), children: "Message & API" })] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsx("div", { className: "mx-auto max-w-3xl p-4", children: tab === "admin_auth" ? _jsx(AdminAuthTab, {}) : _jsx(MessageApiTab, {}) }) })] }));
}
function AdminAuthTab() {
    const { data } = useQuery({
        queryKey: ["audit"],
        queryFn: () => api.get("/v1/admin/audit?limit=200"),
    });
    return (_jsxs("table", { className: "w-full text-sm", children: [_jsx("thead", { children: _jsxs("tr", { className: "border-b border-border text-left text-xs text-fg-subtle", children: [_jsx("th", { className: "pb-2 font-medium", children: "Time" }), _jsx("th", { className: "pb-2 font-medium", children: "Actor" }), _jsx("th", { className: "pb-2 font-medium", children: "Action" }), _jsx("th", { className: "pb-2 font-medium", children: "Target" }), _jsx("th", { className: "pb-2 font-medium", children: "IP" })] }) }), _jsx("tbody", { children: data?.items.map((e) => (_jsxs("tr", { className: "border-b border-border/50", children: [_jsx("td", { className: "py-2 text-xs text-fg-subtle", children: new Date(e.created_at).toLocaleString() }), _jsx("td", { className: "py-2", children: _jsx(Badge, { variant: "outline", className: "text-xxs", children: e.actor_type }) }), _jsx("td", { className: "py-2 font-mono text-xs", children: e.action }), _jsx("td", { className: "py-2 text-xs text-fg-muted", children: e.target_type ? `${e.target_type}:${e.target_id?.slice(0, 8)}` : "—" }), _jsx("td", { className: "py-2 text-xs text-fg-subtle", children: e.ip ?? "—" })] }, e.id))) })] }));
}
function MessageApiTab() {
    const queryClient = useQueryClient();
    const { data: settings } = useQuery({
        queryKey: ["audit-settings"],
        queryFn: () => api.get("/v1/admin/audit-settings"),
    });
    const { data: events } = useQuery({
        queryKey: ["events"],
        queryFn: () => api.get("/v1/admin/events?limit=100"),
        enabled: settings?.message_events_enabled || settings?.api_access_log_enabled,
    });
    const toggleMutation = useMutation({
        mutationFn: (body) => api.patch("/v1/admin/audit-settings", body),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["audit-settings"] });
            queryClient.invalidateQueries({ queryKey: ["events"] });
            toast.success("Audit settings updated");
        },
    });
    const enabled = settings?.message_events_enabled || settings?.api_access_log_enabled;
    return (_jsxs("div", { className: "space-y-4", children: [_jsxs("div", { className: "rounded-lg border border-border bg-bg-subtle p-4", children: [_jsx("h3", { className: "mb-3 text-sm font-semibold", children: "Event Logging" }), _jsx("p", { className: "mb-3 text-xs text-fg-muted", children: "High-volume message and API access events are stored in a separate log with retention limits. Enable per-category below. Default: off." }), _jsxs("div", { className: "space-y-2", children: [_jsx(ToggleRow, { label: "Message events", description: "Log every message sent/received/replied", enabled: settings?.message_events_enabled ?? false, onToggle: () => toggleMutation.mutate({ message_events_enabled: !settings?.message_events_enabled }) }), _jsx(ToggleRow, { label: "API access log", description: "Log every API key authentication", enabled: settings?.api_access_log_enabled ?? false, onToggle: () => toggleMutation.mutate({ api_access_log_enabled: !settings?.api_access_log_enabled }) })] }), (settings?.message_events_enabled || settings?.api_access_log_enabled) && (_jsxs("div", { className: "mt-3 flex gap-4 text-xs text-fg-subtle", children: [_jsxs("span", { children: ["Message retention: ", settings?.message_event_retention_days ?? 90, " days"] }), _jsxs("span", { children: ["API access retention: ", settings?.api_access_retention_days ?? 30, " days"] })] }))] }), enabled ? (_jsxs("table", { className: "w-full text-sm", children: [_jsx("thead", { children: _jsxs("tr", { className: "border-b border-border text-left text-xs text-fg-subtle", children: [_jsx("th", { className: "pb-2 font-medium", children: "Time" }), _jsx("th", { className: "pb-2 font-medium", children: "Category" }), _jsx("th", { className: "pb-2 font-medium", children: "Event" }), _jsx("th", { className: "pb-2 font-medium", children: "Actor" })] }) }), _jsx("tbody", { children: events?.items.map((e) => (_jsxs("tr", { className: "border-b border-border/50", children: [_jsx("td", { className: "py-2 text-xs text-fg-subtle", children: new Date(e.created_at).toLocaleString() }), _jsx("td", { className: "py-2", children: _jsx(Badge, { variant: "outline", className: "text-xxs", children: e.category }) }), _jsx("td", { className: "py-2 font-mono text-xs", children: e.event_type }), _jsx("td", { className: "py-2 text-xs text-fg-muted", children: e.actor_type ?? "—" })] }, e.id))) })] })) : (_jsx("div", { className: "py-10 text-center text-sm text-fg-subtle", children: "Message & API event logging is disabled. Enable above to start capturing." }))] }));
}
function ToggleRow({ label, description, enabled, onToggle }) {
    return (_jsxs("div", { className: "flex items-center justify-between", children: [_jsxs("div", { children: [_jsx("div", { className: "text-sm font-medium", children: label }), _jsx("div", { className: "text-xs text-fg-subtle", children: description })] }), _jsx(Button, { variant: "ghost", size: "sm", onClick: onToggle, children: enabled ? _jsx(ToggleRight, { className: "size-5 text-success" }) : _jsx(ToggleLeft, { className: "size-5 text-fg-subtle" }) })] }));
}
export function BillingView() {
    const queryClient = useQueryClient();
    const { data } = useQuery({
        queryKey: ["usage"],
        queryFn: () => api.get("/v1/admin/usage"),
    });
    const { data: plan } = useQuery({
        queryKey: ["plan"],
        queryFn: () => api.get("/v1/admin/plan"),
    });
    const [editing, setEditing] = useState(false);
    const [name, setName] = useState("");
    const [inboxes, setInboxes] = useState("");
    const [messages, setMessages] = useState("");
    const [storage, setStorage] = useState("");
    const saveMutation = useMutation({
        mutationFn: async () => {
            await api.put("/v1/admin/plan", {
                name: name || "custom",
                monthly_inboxes_limit: inboxes ? Number(inboxes) : null,
                monthly_messages_limit: messages ? Number(messages) : null,
                monthly_storage_mb: storage ? Number(storage) : null,
            });
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["plan"] });
            queryClient.invalidateQueries({ queryKey: ["usage"] });
            setEditing(false);
            toast.success("Plan updated");
        },
    });
    // Sync local form when plan loads
    if (plan?.plan && !editing && name === "" && plan.plan.name) {
        setName(plan.plan.name);
        setInboxes(plan.plan.monthly_inboxes_limit?.toString() ?? "");
        setMessages(plan.plan.monthly_messages_limit?.toString() ?? "");
        setStorage(plan.plan.monthly_storage_mb?.toString() ?? "");
    }
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(Receipt, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Billing & usage" })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl space-y-3 p-4", children: [_jsxs("div", { className: "rounded-lg border border-border bg-bg-subtle p-4", children: [_jsxs("div", { className: "mb-2 flex items-center justify-between", children: [_jsx("h2", { className: "text-sm font-semibold", children: "Plan" }), !editing ? (_jsx(Button, { variant: "secondary", size: "sm", onClick: () => setEditing(true), children: "Edit" })) : (_jsxs("div", { className: "flex gap-2", children: [_jsx(Button, { variant: "ghost", size: "sm", onClick: () => setEditing(false), children: "Cancel" }), _jsx(Button, { size: "sm", onClick: () => saveMutation.mutate(), disabled: saveMutation.isPending, children: "Save" })] }))] }), editing ? (_jsxs("div", { className: "grid grid-cols-2 gap-2", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Name" }), _jsx(Input, { value: name, onChange: (e) => setName(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Inboxes/mo (blank=\u221E)" }), _jsx(Input, { type: "number", value: inboxes, onChange: (e) => setInboxes(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Messages/mo (blank=\u221E)" }), _jsx(Input, { type: "number", value: messages, onChange: (e) => setMessages(e.target.value) })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Storage MB (blank=\u221E)" }), _jsx(Input, { type: "number", value: storage, onChange: (e) => setStorage(e.target.value) })] })] })) : (_jsxs("div", { className: "space-y-1 text-sm", children: [_jsxs("div", { children: ["Name: ", _jsx("span", { className: "font-medium", children: plan?.plan?.name ?? "no plan" })] }), _jsxs("div", { children: ["Inboxes: ", _jsx("span", { className: "font-medium", children: plan?.plan?.monthly_inboxes_limit ?? "∞" })] }), _jsxs("div", { children: ["Messages: ", _jsx("span", { className: "font-medium", children: plan?.plan?.monthly_messages_limit ?? "∞" })] }), _jsxs("div", { children: ["Storage: ", _jsx("span", { className: "font-medium", children: plan?.plan?.monthly_storage_mb ? `${plan.plan.monthly_storage_mb} MB` : "∞" })] })] }))] }), data?.metrics.map((m) => (_jsxs("div", { className: "rounded-lg border border-border bg-bg-subtle p-3", children: [_jsxs("div", { className: "mb-1 flex items-center justify-between", children: [_jsx("span", { className: "text-sm font-medium", children: m.metric }), _jsxs("span", { className: "text-xs text-fg-muted", children: [m.used, " / ", m.limit ?? "∞"] })] }), _jsx("div", { className: "h-1.5 overflow-hidden rounded-full bg-bg-muted", children: _jsx("div", { className: "h-full rounded-full bg-accent transition-all", style: { width: `${Math.min(m.pct, 100)}%` } }) })] }, m.metric)))] }) })] }));
}
export function KeysView() {
    const queryClient = useQueryClient();
    const [showCreate, setShowCreate] = useState(false);
    const [createdKey, setCreatedKey] = useState(null);
    const { data } = useQuery({
        queryKey: ["api_keys"],
        queryFn: () => api.get("/v1/api_keys"),
    });
    const revokeMutation = useMutation({
        mutationFn: (id) => api.delete(`/v1/api_keys/${id}`),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["api_keys"] });
            toast.success("Key revoked");
        },
    });
    const rotateMutation = useMutation({
        mutationFn: (id) => api.post(`/v1/api_keys/${id}/rotate`),
        onSuccess: (r) => {
            queryClient.invalidateQueries({ queryKey: ["api_keys"] });
            setCreatedKey(r.key);
            toast.success(`Key rotated — old key valid for ${r.grace_hours}h`);
        },
    });
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(KeyRound, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "API keys" }), _jsxs(Button, { size: "sm", className: "ml-auto", onClick: () => setShowCreate(true), children: [_jsx(Plus, { className: "size-3.5" }), " New key"] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl p-4", children: [_jsxs("table", { className: "w-full text-sm", children: [_jsx("thead", { children: _jsxs("tr", { className: "border-b border-border text-left text-xs text-fg-subtle", children: [_jsx("th", { className: "pb-2 font-medium", children: "Name" }), _jsx("th", { className: "pb-2 font-medium", children: "Prefix" }), _jsx("th", { className: "pb-2 font-medium", children: "Role" }), _jsx("th", { className: "pb-2 font-medium", children: "Rate limit" }), _jsx("th", { className: "pb-2 font-medium", children: "Last used" }), _jsx("th", { className: "pb-2 font-medium" })] }) }), _jsx("tbody", { children: data?.items.map((k) => (_jsxs("tr", { className: "border-b border-border/50", children: [_jsx("td", { className: "py-2 font-medium", children: k.name }), _jsx("td", { className: "py-2", children: _jsx("code", { className: "text-xxs text-fg-subtle", children: k.prefix }) }), _jsx("td", { className: "py-2", children: k.role && _jsx(Badge, { variant: "outline", className: "text-xxs", children: k.role }) }), _jsx("td", { className: "py-2 text-xs text-fg-muted", children: k.rate_limit_per_minute ? `${k.rate_limit_per_minute}/min` : "—" }), _jsx("td", { className: "py-2 text-xs text-fg-subtle", children: k.last_used_at ? new Date(k.last_used_at).toLocaleDateString() : "never" }), _jsxs("td", { className: "py-2 text-right", children: [_jsx(Button, { variant: "ghost", size: "sm", onClick: () => rotateMutation.mutate(k.id), disabled: rotateMutation.isPending, children: "Rotate" }), _jsx(Button, { variant: "ghost", size: "sm", className: "text-danger", onClick: () => revokeMutation.mutate(k.id), disabled: revokeMutation.isPending, children: "Revoke" })] })] }, k.id))) })] }), data?.items.length === 0 && (_jsx("p", { className: "py-10 text-center text-sm text-fg-subtle", children: "No API keys yet. Create one to get started." }))] }) }), showCreate && _jsx(CreateKeyDialog, { onClose: () => setShowCreate(false), onCreated: (key) => setCreatedKey(key) }), createdKey && (_jsx(Dialog, { open: !!createdKey, onOpenChange: (o) => !o && setCreatedKey(null), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "API key created" }) }), _jsx("p", { className: "text-sm text-fg-muted", children: "Copy your key now \u2014 it won't be shown again." }), _jsx("code", { className: "block break-all rounded-md bg-bg-muted p-2 font-mono text-xs", children: createdKey }), _jsx(Button, { onClick: () => navigator.clipboard.writeText(createdKey), children: "Copy" })] }) }))] }));
}
function CreateKeyDialog({ onClose, onCreated }) {
    const [name, setName] = useState("");
    const [role, setRole] = useState("reader");
    const [rateLimit, setRateLimit] = useState("");
    const [ipAllow, setIpAllow] = useState("");
    const [expiresAt, setExpiresAt] = useState("");
    const create = async () => {
        const r = await api.post("/v1/api_keys", {
            name,
            role,
            rate_limit_per_minute: rateLimit ? Number(rateLimit) : null,
            ip_allow_list: ipAllow ? ipAllow.split(",").map((s) => s.trim()).filter(Boolean) : null,
            expires_at: expiresAt || null,
        });
        onClose();
        onCreated(r.key);
    };
    return (_jsx(Dialog, { open: true, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "New API key" }) }), _jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Name" }), _jsx(Input, { value: name, onChange: (e) => setName(e.target.value), placeholder: "Production agent" })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Role preset" }), _jsxs("select", { className: "input", value: role, onChange: (e) => setRole(e.target.value), children: [_jsx("option", { value: "reader", children: "reader (read-only)" }), _jsx("option", { value: "sender", children: "sender (send + read)" }), _jsx("option", { value: "agent", children: "agent (drafts, no direct send)" }), _jsx("option", { value: "admin", children: "admin (all scopes)" })] })] }), _jsxs("div", { className: "grid grid-cols-2 gap-2", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Rate limit /min (optional)" }), _jsx(Input, { type: "number", value: rateLimit, onChange: (e) => setRateLimit(e.target.value), placeholder: "60" })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Expires (optional)" }), _jsx(Input, { type: "datetime-local", value: expiresAt, onChange: (e) => setExpiresAt(e.target.value) })] })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "IP allow list (comma-separated, optional)" }), _jsx(Input, { value: ipAllow, onChange: (e) => setIpAllow(e.target.value), placeholder: "10.0.0.0/8, 192.168.1.1" })] })] }), _jsxs("div", { className: "flex justify-end gap-2", children: [_jsx(Button, { variant: "secondary", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: create, disabled: !name, children: "Create key" })] })] }) }));
}
export function WebhooksView() {
    const queryClient = useQueryClient();
    const [showCreate, setShowCreate] = useState(false);
    const [createdSecret, setCreatedSecret] = useState(null);
    const { data } = useQuery({
        queryKey: ["webhooks"],
        queryFn: () => api.get("/v1/webhooks"),
    });
    const deleteMutation = useMutation({
        mutationFn: (id) => api.delete(`/v1/webhooks/${id}`),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["webhooks"] });
            toast.success("Webhook deleted");
        },
    });
    const toggleStatus = async (id, current) => {
        await api.patch(`/v1/webhooks/${id}`, { status: current === "active" ? "disabled" : "active" });
        queryClient.invalidateQueries({ queryKey: ["webhooks"] });
    };
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(Webhook, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Webhooks" }), _jsxs(Button, { size: "sm", className: "ml-auto", onClick: () => setShowCreate(true), children: [_jsx(Plus, { className: "size-3.5" }), " New webhook"] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl space-y-3 p-4", children: [data?.items.map((w) => (_jsxs("div", { className: "rounded-lg border border-border bg-bg-subtle p-3", children: [_jsxs("div", { className: "flex items-center gap-2", children: [_jsx("code", { className: "truncate text-sm", children: w.url }), _jsx(Badge, { variant: w.status === "active" ? "accent" : "outline", className: "text-xxs", children: w.status }), _jsx(Button, { variant: "ghost", size: "sm", className: "ml-auto", onClick: () => toggleStatus(w.id, w.status), children: w.status === "active" ? "Disable" : "Enable" }), _jsx(Button, { variant: "ghost", size: "sm", className: "text-danger", onClick: () => deleteMutation.mutate(w.id), children: "Delete" })] }), _jsx("div", { className: "mt-2 flex flex-wrap gap-1", children: w.events.map((e) => (_jsx(Badge, { variant: "outline", className: "text-xxs font-mono", children: e }, e))) })] }, w.id))), data?.items.length === 0 && (_jsx("p", { className: "py-10 text-center text-sm text-fg-subtle", children: "No webhooks configured." }))] }) }), showCreate && _jsx(CreateWebhookDialog, { onClose: () => setShowCreate(false), onCreated: (s) => setCreatedSecret(s) }), createdSecret && (_jsx(Dialog, { open: !!createdSecret, onOpenChange: (o) => !o && setCreatedSecret(null), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "Webhook secret" }) }), _jsx("p", { className: "text-sm text-fg-muted", children: "Signing secret \u2014 copy now. Used to verify payloads (HMAC-SHA256)." }), _jsx("code", { className: "block break-all rounded-md bg-bg-muted p-2 font-mono text-xs", children: createdSecret }), _jsx(Button, { onClick: () => navigator.clipboard.writeText(createdSecret), children: "Copy" })] }) }))] }));
}
const WEBHOOK_EVENTS = [
    "message.received", "message.sent", "message.delivered", "message.bounced",
    "message.complained", "message.rejected", "draft.pending_approval", "draft.approved",
    "draft.rejected", "draft.expired", "draft.sent", "thread.created", "thread.updated",
];
function CreateWebhookDialog({ onClose, onCreated }) {
    const [url, setUrl] = useState("");
    const [events, setEvents] = useState(["message.received", "message.sent"]);
    const toggle = (e) => setEvents((cur) => (cur.includes(e) ? cur.filter((x) => x !== e) : [...cur, e]));
    const create = async () => {
        const r = await api.post("/v1/webhooks", { url, events });
        onClose();
        onCreated(r.secret);
    };
    return (_jsx(Dialog, { open: true, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "New webhook" }) }), _jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Endpoint URL" }), _jsx(Input, { value: url, onChange: (e) => setUrl(e.target.value), placeholder: "https://your-app.com/hooks/myronai" })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Events" }), _jsx("div", { className: "grid grid-cols-2 gap-1 rounded-md border border-border p-2", children: WEBHOOK_EVENTS.map((e) => (_jsxs("label", { className: "flex items-center gap-2 text-xs", children: [_jsx("input", { type: "checkbox", checked: events.includes(e), onChange: () => toggle(e) }), _jsx("span", { className: "font-mono", children: e })] }, e))) })] })] }), _jsxs("div", { className: "flex justify-end gap-2", children: [_jsx(Button, { variant: "secondary", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: create, disabled: !url || events.length === 0, children: "Create" })] })] }) }));
}
export function PoliciesView() {
    const queryClient = useQueryClient();
    const [showCreate, setShowCreate] = useState(false);
    const { data } = useQuery({
        queryKey: ["policies"],
        queryFn: () => api.get("/v1/policies"),
    });
    const toggleMutation = useMutation({
        mutationFn: async ({ id, isActive }) => api.patch(`/v1/policies/${id}`, { is_active: !isActive }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ["policies"] }),
    });
    const deleteMutation = useMutation({
        mutationFn: (id) => api.delete(`/v1/policies/${id}`),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["policies"] });
            toast.success("Policy deleted");
        },
    });
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(Shield, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Approval policies" }), _jsxs(Button, { size: "sm", className: "ml-auto", onClick: () => setShowCreate(true), children: [_jsx(Plus, { className: "size-3.5" }), " New policy"] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl space-y-3 p-4", children: [data?.items.map((p) => (_jsxs("div", { className: "rounded-lg border border-border bg-bg-subtle p-3", children: [_jsxs("div", { className: "flex items-center gap-2", children: [_jsx("span", { className: "font-medium", children: p.name }), _jsx(Badge, { variant: "outline", className: "text-xxs", children: p.scope }), _jsxs(Badge, { variant: p.default_effect === "deny" ? "outline" : p.default_effect === "allow" ? "accent" : "outline", className: "text-xxs", children: ["default: ", p.default_effect] }), !p.is_active && _jsx(Badge, { variant: "outline", className: "text-xxs", children: "inactive" }), _jsx(Button, { variant: "ghost", size: "sm", className: "ml-auto", onClick: () => toggleMutation.mutate({ id: p.id, isActive: p.is_active }), children: p.is_active ? "Disable" : "Enable" }), _jsx(Button, { variant: "ghost", size: "sm", className: "text-danger", onClick: () => deleteMutation.mutate(p.id), children: "Delete" })] }), p.auto_reject_after_minutes && (_jsxs("p", { className: "mt-1 text-xxs text-fg-subtle", children: ["Auto-reject after ", p.auto_reject_after_minutes, "min"] })), _jsxs("div", { className: "mt-2 space-y-1", children: [p.rules.map((r, i) => (_jsxs("div", { className: "rounded border border-border/50 bg-bg p-1.5 text-xs", children: [_jsx("span", { className: "font-mono text-fg-muted", children: r.effect === "require_approval" ? "⛔ approve" : r.effect === "allow" ? "✅ allow" : "🚫 deny" }), " ", _jsxs("span", { className: "text-fg-subtle", children: ["when ", r.conditions.length === 0 ? "(no conditions)" : r.conditions.map((c) => `${c.field} ${c.op} ${String(c.value)}`).join(" AND ")] }), r.reason && _jsxs("span", { className: "text-fg-subtle", children: [" \u2014 ", r.reason] })] }, i))), p.rules.length === 0 && _jsx("p", { className: "text-xxs text-fg-subtle", children: "No rules \u2014 falls through to default effect." })] })] }, p.id))), data?.items.length === 0 && (_jsx("p", { className: "py-10 text-center text-sm text-fg-subtle", children: "No policies. Without one, all agent sends fall through to the default effect." }))] }) }), showCreate && _jsx(CreatePolicyDialog, { onClose: () => setShowCreate(false) })] }));
}
function CreatePolicyDialog({ onClose }) {
    const queryClient = useQueryClient();
    const [name, setName] = useState("");
    const [defaultEffect, setDefaultEffect] = useState("require_approval");
    const [autoReject, setAutoReject] = useState("");
    const create = async () => {
        await api.post("/v1/policies", {
            name,
            scope: "org",
            default_effect: defaultEffect,
            rules: [],
            auto_reject_after_minutes: autoReject ? Number(autoReject) : null,
        });
        queryClient.invalidateQueries({ queryKey: ["policies"] });
        toast.success("Policy created");
        onClose();
    };
    return (_jsx(Dialog, { open: true, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "New approval policy" }) }), _jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Policy name" }), _jsx(Input, { value: name, onChange: (e) => setName(e.target.value), placeholder: "Default org policy" })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Default effect (when no rule matches)" }), _jsxs("select", { className: "input", value: defaultEffect, onChange: (e) => setDefaultEffect(e.target.value), children: [_jsx("option", { value: "require_approval", children: "require_approval" }), _jsx("option", { value: "allow", children: "allow" }), _jsx("option", { value: "deny", children: "deny" })] })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Auto-reject after (minutes, optional)" }), _jsx(Input, { type: "number", value: autoReject, onChange: (e) => setAutoReject(e.target.value), placeholder: "60" })] }), _jsx("p", { className: "text-xs text-fg-subtle", children: "Rules can be added via the API after creation. This form sets the name + default behavior." })] }), _jsxs("div", { className: "flex justify-end gap-2", children: [_jsx(Button, { variant: "secondary", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: create, disabled: !name, children: "Create" })] })] }) }));
}
// ── Suppressions (bounce / complaint list) ─────────────────────────────────
export function SuppressionsView() {
    const queryClient = useQueryClient();
    const [showAdd, setShowAdd] = useState(false);
    const [filter, setFilter] = useState("");
    const { data } = useQuery({
        queryKey: ["suppressions"],
        queryFn: () => api.get("/v1/admin/suppressions"),
    });
    const deleteMutation = useMutation({
        mutationFn: (id) => api.delete(`/v1/admin/suppressions/${id}`),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["suppressions"] });
            toast.success("Suppression removed");
        },
    });
    const items = (data?.items ?? []).filter((s) => !filter || s.recipient_email.includes(filter) || s.reason.includes(filter));
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(Ban, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Suppressions" }), _jsx(Input, { className: "ml-auto h-7 w-48 text-xs", placeholder: "Filter email or reason\u2026", value: filter, onChange: (e) => setFilter(e.target.value) }), _jsxs(Button, { size: "sm", onClick: () => setShowAdd(true), children: [_jsx(Plus, { className: "size-3.5" }), " Add"] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl p-4", children: [_jsxs("table", { className: "w-full text-sm", children: [_jsx("thead", { children: _jsxs("tr", { className: "border-b border-border text-left text-xs text-fg-subtle", children: [_jsx("th", { className: "pb-2 font-medium", children: "Recipient" }), _jsx("th", { className: "pb-2 font-medium", children: "Reason" }), _jsx("th", { className: "pb-2 font-medium", children: "Source" }), _jsx("th", { className: "pb-2 font-medium", children: "Expires" }), _jsx("th", { className: "pb-2 font-medium" })] }) }), _jsx("tbody", { children: items.map((s) => (_jsxs("tr", { className: "border-b border-border/50", children: [_jsx("td", { className: "py-2 font-mono text-xs", children: s.recipient_email }), _jsx("td", { className: "py-2", children: _jsx(Badge, { variant: "outline", className: "text-xxs", children: s.reason }) }), _jsxs("td", { className: "py-2 text-xs text-fg-subtle", children: [s.source, s.provider ? ` (${s.provider})` : ""] }), _jsx("td", { className: "py-2 text-xs text-fg-subtle", children: s.expires_at ? new Date(s.expires_at).toLocaleString() : "permanent" }), _jsx("td", { className: "py-2 text-right", children: _jsx(Button, { variant: "ghost", size: "sm", className: "text-danger", onClick: () => deleteMutation.mutate(s.id), children: "Remove" }) })] }, s.id))) })] }), items.length === 0 && (_jsx("p", { className: "py-10 text-center text-sm text-fg-subtle", children: "No suppressed recipients. Bounces and complaints from your provider will appear here automatically." }))] }) }), showAdd && _jsx(AddSuppressionDialog, { onClose: () => setShowAdd(false) })] }));
}
function AddSuppressionDialog({ onClose }) {
    const queryClient = useQueryClient();
    const [email, setEmail] = useState("");
    const [reason, setReason] = useState("manual");
    const create = async () => {
        await api.post("/v1/admin/suppressions", { recipient_email: email, reason });
        queryClient.invalidateQueries({ queryKey: ["suppressions"] });
        toast.success("Suppression added");
        onClose();
    };
    return (_jsx(Dialog, { open: true, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "Suppress a recipient" }) }), _jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Recipient email" }), _jsx(Input, { value: email, onChange: (e) => setEmail(e.target.value), placeholder: "spammy@bad-actor.com" })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Reason" }), _jsxs("select", { className: "input", value: reason, onChange: (e) => setReason(e.target.value), children: [_jsx("option", { value: "manual", children: "manual (admin block)" }), _jsx("option", { value: "hard_bounce", children: "hard_bounce (permanent)" }), _jsx("option", { value: "soft_bounce", children: "soft_bounce (cooldown)" }), _jsx("option", { value: "complaint", children: "complaint (unsubscribe/spam)" }), _jsx("option", { value: "spam", children: "spam" })] })] })] }), _jsxs("div", { className: "flex justify-end gap-2", children: [_jsx(Button, { variant: "secondary", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: create, disabled: !email, children: "Add" })] })] }) }));
}
// ── Org Settings ───────────────────────────────────────────────────────────
export function OrgSettingsView() {
    const queryClient = useQueryClient();
    const { data } = useQuery({
        queryKey: ["org-settings"],
        queryFn: () => api.get("/v1/admin/org-settings"),
    });
    const [defaultDays, setDefaultDays] = useState("");
    if (data && defaultDays === "" && data.retention?.default_days !== null && data.retention?.default_days !== undefined) {
        setDefaultDays(String(data.retention.default_days));
    }
    const save = async () => {
        await api.patch("/v1/admin/org-settings", {
            retention: { default_days: defaultDays ? Number(defaultDays) : null },
        });
        queryClient.invalidateQueries({ queryKey: ["org-settings"] });
        toast.success("Org settings saved");
    };
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(Settings, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Org settings" })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsx("div", { className: "mx-auto max-w-2xl space-y-4 p-4", children: _jsxs("div", { className: "rounded-lg border border-border bg-bg-subtle p-4", children: [_jsx("h2", { className: "mb-2 text-sm font-semibold", children: "Message retention" }), _jsx("p", { className: "mb-3 text-xs text-fg-muted", children: "Default number of days to keep messages for inboxes without a per-inbox policy. Blank = keep forever. The housekeeping worker sweeps expired threads every minute." }), _jsx("label", { className: "label", children: "Default retention (days)" }), _jsxs("div", { className: "flex gap-2", children: [_jsx(Input, { type: "number", value: defaultDays, onChange: (e) => setDefaultDays(e.target.value), placeholder: "blank = forever" }), _jsx(Button, { onClick: save, children: "Save" })] })] }) }) })] }));
}
// ── DMARC reports ───────────────────────────────────────────────────────────
export function DmarcReportsView() {
    const { data } = useQuery({
        queryKey: ["dmarc-reports"],
        queryFn: () => api.get("/v1/admin/dmarc-reports"),
    });
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(FileBarChart, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "DMARC reports" })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-4xl p-4", children: [_jsxs("p", { className: "mb-4 text-xs text-fg-subtle", children: ["Aggregate (rua) reports received for your domains. These show who is sending mail on your behalf and whether it passes SPF/DKIM. Reports are captured automatically when mailed to your ", _jsx("code", { children: "dmarc@" }), " / ", _jsx("code", { children: "rua@" }), " addresses."] }), _jsxs("table", { className: "w-full text-sm", children: [_jsx("thead", { children: _jsxs("tr", { className: "border-b border-border text-left text-xs text-fg-subtle", children: [_jsx("th", { className: "pb-2 font-medium", children: "Domain" }), _jsx("th", { className: "pb-2 font-medium", children: "Reporter" }), _jsx("th", { className: "pb-2 font-medium", children: "Period" }), _jsx("th", { className: "pb-2 font-medium text-right", children: "Total" }), _jsx("th", { className: "pb-2 font-medium text-right", children: "SPF\u2713" }), _jsx("th", { className: "pb-2 font-medium text-right", children: "DKIM\u2713" }), _jsx("th", { className: "pb-2 font-medium text-right", children: "Failed" })] }) }), _jsx("tbody", { children: data?.items.map((r) => (_jsxs("tr", { className: "border-b border-border/50", children: [_jsx("td", { className: "py-2 font-mono text-xs", children: r.domain }), _jsx("td", { className: "py-2 text-xs text-fg-muted", children: r.reporting_org ?? "—" }), _jsxs("td", { className: "py-2 text-xxs text-fg-subtle", children: [r.begin_date ? new Date(r.begin_date).toLocaleDateString() : "—", r.end_date ? ` → ${new Date(r.end_date).toLocaleDateString()}` : ""] }), _jsx("td", { className: "py-2 text-right text-xs", children: r.total_messages }), _jsx("td", { className: "py-2 text-right text-xs text-success", children: r.passed_spf }), _jsx("td", { className: "py-2 text-right text-xs text-success", children: r.passed_dkim }), _jsx("td", { className: "py-2 text-right text-xs", children: r.failed > 0 ? _jsx("span", { className: "text-danger", children: r.failed }) : _jsx("span", { className: "text-fg-subtle", children: "0" }) })] }, r.id))) })] }), data?.items.length === 0 && (_jsxs("p", { className: "py-10 text-center text-sm text-fg-subtle", children: ["No DMARC reports yet. Configure a ", _jsx("code", { children: "rua=mailto:dmarc@yourdomain.com" }), " record and reporters (Google, Yahoo, etc.) will begin sending aggregate reports."] }))] }) })] }));
}
