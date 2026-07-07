import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Bot, CheckCircle2, Globe, Inbox, KeyRound, Users } from "lucide-react";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
export const Route = createFileRoute("/admin/")({
    component: AdminDashboard,
});
function AdminDashboard() {
    const { data: stats } = useQuery({
        queryKey: ["admin-stats"],
        queryFn: () => api.get("/v1/admin/stats"),
    });
    const cards = [
        { label: "Inboxes", value: stats?.inboxes ?? "—", icon: Inbox, to: "/admin/domains" },
        { label: "Agents", value: stats?.agents ?? "—", icon: Bot, to: "/admin/agents" },
        { label: "Messages", value: stats?.messages ?? "—", icon: Inbox, to: "/admin/audit" },
        { label: "Pending Approvals", value: stats?.pending_approvals ?? "—", icon: CheckCircle2, to: "/approvals" },
    ];
    const links = [
        { to: "/admin/users", label: "Manage Users", icon: Users },
        { to: "/admin/agents", label: "Manage Agents", icon: Bot },
        { to: "/admin/domains", label: "Domains & DNS", icon: Globe },
        { to: "/admin/keys", label: "API Keys", icon: KeyRound },
    ];
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsx("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: _jsx("h1", { className: "text-sm font-semibold", children: "Admin Dashboard" }) }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl space-y-4 p-4", children: [_jsx("div", { className: "grid grid-cols-2 gap-3 sm:grid-cols-4", children: cards.map((card) => (_jsx(Card, { children: _jsxs(CardContent, { className: "p-3", children: [_jsxs("div", { className: "flex items-center gap-2", children: [_jsx(card.icon, { className: "size-4 text-fg-subtle" }), _jsx("span", { className: "text-2xl font-bold", children: card.value })] }), _jsx("div", { className: "mt-1 text-xs text-fg-muted", children: card.label })] }) }, card.label))) }), _jsxs(Card, { children: [_jsx(CardHeader, { children: _jsx(CardTitle, { children: "Quick Actions" }) }), _jsx(CardContent, { className: "grid grid-cols-2 gap-2", children: links.map((link) => (_jsxs(Link, { to: link.to, className: "flex items-center gap-2 rounded-md border border-border bg-bg p-3 text-sm transition-colors hover:bg-bg-muted", children: [_jsx(link.icon, { className: "size-4 text-accent" }), link.label] }, link.to))) })] })] }) })] }));
}
