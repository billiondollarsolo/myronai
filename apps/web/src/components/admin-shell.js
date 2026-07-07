import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { ArrowLeft, Ban, Bot, FileBarChart, Globe, KeyRound, Receipt, ScrollText, Settings, Shield, Users, Webhook, } from "lucide-react";
import { cn } from "@/lib/utils";
const adminNav = [
    { to: "/admin", label: "Dashboard", icon: Settings, exact: true },
    { to: "/admin/users", label: "Users", icon: Users },
    { to: "/admin/agents", label: "Agents", icon: Bot },
    { to: "/admin/groups", label: "Groups", icon: Users },
    { to: "/admin/domains", label: "Domains", icon: Globe },
    { to: "/admin/dmarc", label: "DMARC Reports", icon: FileBarChart },
    { to: "/admin/keys", label: "API Keys", icon: KeyRound },
    { to: "/admin/webhooks", label: "Webhooks", icon: Webhook },
    { to: "/admin/policies", label: "Policies", icon: Shield },
    { to: "/admin/suppressions", label: "Suppressions", icon: Ban },
    { to: "/admin/billing", label: "Billing", icon: Receipt },
    { to: "/admin/settings", label: "Org Settings", icon: Settings },
    { to: "/admin/audit", label: "Audit Log", icon: ScrollText },
];
/** Admin layout — separate from the mail sidebar. Has a "Back to Mail" button. */
export function AdminShell() {
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    return (_jsxs("div", { className: "flex h-screen overflow-hidden bg-bg text-fg", children: [_jsxs("aside", { className: "flex w-56 shrink-0 flex-col border-r border-border bg-bg-subtle", children: [_jsxs("div", { className: "flex h-12 items-center gap-2 px-3", children: [_jsx("div", { className: "flex size-6 items-center justify-center rounded-md bg-accent text-accent-fg", children: _jsx(Shield, { className: "size-3.5" }) }), _jsx("span", { className: "text-sm font-semibold tracking-tight", children: "Admin" })] }), _jsx("div", { className: "px-2 pb-2", children: _jsxs(Link, { to: "/mail", className: "flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-bg-muted/60 hover:text-fg", children: [_jsx(ArrowLeft, { className: "size-4" }), "Back to Mail"] }) }), _jsx("nav", { className: "flex flex-1 flex-col gap-0.5 px-2", children: adminNav.map((item) => {
                            const active = item.exact ? pathname === item.to : pathname.startsWith(item.to);
                            const Icon = item.icon;
                            return (_jsxs(Link, { to: item.to, className: cn("flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors", active ? "bg-bg-muted text-fg" : "text-fg-muted hover:bg-bg-muted/60 hover:text-fg"), children: [_jsx(Icon, { className: "size-4" }), item.label] }, item.to));
                        }) })] }), _jsx("div", { className: "flex flex-1 flex-col overflow-hidden", children: _jsx(Outlet, {}) })] }));
}
