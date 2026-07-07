import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { Link, Outlet, useRouterState, useNavigate } from "@tanstack/react-router";
import { Bot, CheckCircle2, ChevronDown, ChevronRight, Inbox as InboxIcon, Moon, Send, Settings as SettingsIcon, Star, Sun, Trash2, FileEdit, Shield, } from "lucide-react";
import { useState } from "react";
import { CommandPalette } from "./command-palette";
import { Logo } from "./logo";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip";
import { useTheme } from "@/lib/theme";
import { authClient } from "@/lib/auth-client";
import { useMailboxTree } from "@/lib/use-mailbox-tree";
import { cn } from "@/lib/utils";
const FOLDERS = [
    { folder: "inbox", label: "Inbox", icon: InboxIcon },
    { folder: "sent", label: "Sent", icon: Send },
    { folder: "drafts", label: "Drafts", icon: FileEdit },
    { folder: "starred", label: "Starred", icon: Star },
    { folder: "trash", label: "Trash", icon: Trash2 },
];
function ThemeToggle() {
    const { theme, toggle } = useTheme();
    return (_jsx(TooltipProvider, { children: _jsxs(Tooltip, { children: [_jsx(TooltipTrigger, { asChild: true, children: _jsx(Button, { variant: "ghost", size: "icon-sm", onClick: toggle, "aria-label": "Toggle theme", children: theme === "dark" ? _jsx(Sun, { className: "size-3.5" }) : _jsx(Moon, { className: "size-3.5" }) }) }), _jsx(TooltipContent, { children: theme === "dark" ? "Switch to light" : "Switch to dark" })] }) }));
}
export function AppShell() {
    const [cmdOpen, setCmdOpen] = useState(false);
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    const { data: session } = authClient.useSession();
    const navigate = useNavigate();
    const { tree, isLoading } = useMailboxTree();
    const user = session?.user;
    const isAdmin = (user?.role ?? "member") === "owner" ||
        (user?.role ?? "member") === "admin";
    // Extract active inbox + folder from URL for highlighting
    const mailMatch = pathname.match(/^\/mail\/([^/]+)(?:\/([^/]+))?/);
    const activeInboxId = mailMatch?.[1];
    const activeFolder = mailMatch?.[2] ?? "inbox";
    return (_jsxs("div", { className: "flex h-screen overflow-hidden bg-bg text-fg", children: [_jsxs("aside", { className: "flex w-60 shrink-0 flex-col border-r border-border bg-bg-subtle", children: [_jsxs("div", { className: "flex h-12 items-center gap-2 px-3", children: [_jsx(Logo, { className: "size-6" }), _jsx("span", { className: "text-sm font-semibold tracking-tight", children: "MyronAI" })] }), _jsx("div", { className: "px-2 pb-2", children: _jsxs(Button, { variant: "secondary", size: "sm", className: "w-full justify-start gap-2", onClick: () => setCmdOpen(true), children: [_jsx("span", { className: "text-fg-subtle", children: "Search\u2026" }), _jsx("span", { className: "ml-auto kbd", children: "\u2318K" })] }) }), _jsx("div", { className: "px-2 pb-1", children: _jsxs(Link, { to: "/approvals", className: cn("flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors", pathname.startsWith("/approvals") ? "bg-bg-muted text-fg" : "text-fg-muted hover:bg-bg-muted/60 hover:text-fg"), children: [_jsx(CheckCircle2, { className: "size-4" }), "Approvals", tree.totalPending > 0 && (_jsx("span", { className: "ml-auto inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-[10px] font-bold text-white", children: tree.totalPending }))] }) }), _jsx("div", { className: "h-px bg-border mx-2 my-1" }), _jsx("div", { className: "flex flex-1 flex-col overflow-y-auto", children: isLoading ? (_jsx("div", { className: "px-3 py-2 text-xs text-fg-subtle", children: "Loading\u2026" })) : (_jsxs(_Fragment, { children: [tree.personal.length > 0 && (_jsx(MailboxSection, { label: "Your Mail", mailboxes: tree.personal, defaultExpandedIds: tree.personal.length === 1 ? new Set(tree.personal.map((m) => m.id)) : new Set([tree.personal[0].id]), activeInboxId: activeInboxId, activeFolder: activeFolder })), tree.agents.length > 0 && (_jsxs("div", { className: "py-1", children: [_jsx(SectionHeader, { label: "Agent Mailboxes" }), tree.agents.map((group) => (_jsx("div", { className: "px-1", children: group.mailboxes.map((mb) => (_jsx(MailboxNode, { mailbox: mb, label: group.agent.name, icon: Bot, defaultExpanded: activeInboxId === mb.id, activeInboxId: activeInboxId, activeFolder: activeFolder, badge: group.pendingCount > 0 ? group.pendingCount : undefined }, mb.id))) }, group.agent.id)))] })), tree.sharedGroups.length > 0 && (_jsx(MailboxSection, { label: "Shared & Groups", mailboxes: tree.sharedGroups, defaultExpandedIds: new Set(), activeInboxId: activeInboxId, activeFolder: activeFolder }))] })) }), _jsxs("div", { className: "border-t border-border px-2 py-1", children: [isAdmin && (_jsxs(Link, { to: "/admin", className: "flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-bg-muted/60 hover:text-fg", children: [_jsx(Shield, { className: "size-4" }), "Admin"] })), _jsxs(Link, { to: "/settings", className: cn("flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors", pathname.startsWith("/settings") ? "bg-bg-muted text-fg" : "text-fg-muted hover:bg-bg-muted/60 hover:text-fg"), children: [_jsx(SettingsIcon, { className: "size-4" }), "Settings"] })] }), _jsx("div", { className: "border-t border-border p-2", children: _jsxs("div", { className: "flex items-center gap-2 rounded-md px-1.5 py-1", children: [_jsx(Avatar, { className: "size-7", children: _jsx(AvatarFallback, { name: user?.name ?? user?.email ?? "?" }) }), _jsxs("div", { className: "flex min-w-0 flex-1 flex-col", children: [_jsx("span", { className: "truncate text-xs font-medium text-fg", children: user?.name ?? "User" }), _jsx("span", { className: "truncate text-xxs text-fg-subtle", children: user?.email })] }), _jsx(ThemeToggle, {}), _jsx(Button, { variant: "ghost", size: "icon-sm", onClick: async () => { await authClient.signOut(); navigate({ to: "/login" }); }, "aria-label": "Sign out", children: _jsx("span", { className: "text-xxs", children: "\u23FB" }) })] }) })] }), _jsx("div", { className: "flex flex-1 flex-col overflow-hidden", children: _jsx(Outlet, {}) }), _jsx(CommandPalette, { open: cmdOpen, onOpenChange: setCmdOpen })] }));
}
// ── Sub-components ──────────────────────────────────────────────────────────
function SectionHeader({ label }) {
    return (_jsx("div", { className: "px-3 pb-0.5 text-xxs font-semibold uppercase tracking-wider text-fg-subtle", children: label }));
}
function MailboxSection({ label, mailboxes, defaultExpandedIds, activeInboxId, activeFolder, }) {
    return (_jsxs("div", { className: "py-1", children: [_jsx(SectionHeader, { label: label }), _jsx("div", { className: "flex flex-col gap-0.5 px-1 pt-0.5", children: mailboxes.map((mb) => (_jsx(MailboxNode, { mailbox: mb, label: mb.display_name ?? mb.email_address.split("@")[0], icon: InboxIcon, defaultExpanded: defaultExpandedIds.has(mb.id) || activeInboxId === mb.id, activeInboxId: activeInboxId, activeFolder: activeFolder }, mb.id))) })] }));
}
function MailboxNode({ mailbox, label, icon: Icon, defaultExpanded, activeInboxId, activeFolder, badge, }) {
    const [expanded, setExpanded] = useState(defaultExpanded);
    const isActiveMailbox = activeInboxId === mailbox.id;
    return (_jsxs("div", { children: [_jsxs("button", { className: "flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left text-sm transition-colors hover:bg-bg-muted/60", onClick: () => setExpanded((v) => !v), children: [expanded ? _jsx(ChevronDown, { className: "size-3 shrink-0 text-fg-subtle" }) : _jsx(ChevronRight, { className: "size-3 shrink-0 text-fg-subtle" }), _jsx(Icon, { className: cn("size-4 shrink-0", isActiveMailbox ? "text-accent" : "text-fg-muted") }), _jsx("span", { className: cn("min-w-0 flex-1 truncate", isActiveMailbox ? "text-fg font-medium" : "text-fg-muted"), children: label }), badge !== undefined && badge > 0 && (_jsx("span", { className: "inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-[10px] font-bold text-white", children: badge }))] }), expanded && (_jsx("div", { className: "ml-3 flex flex-col gap-0.5 border-l border-border pl-2", children: FOLDERS.map((f) => {
                    const active = isActiveMailbox && activeFolder === f.folder;
                    const FolderIcon = f.icon;
                    return (_jsxs(Link, { to: "/mail/$inboxId/$folder", params: { inboxId: mailbox.id, folder: f.folder }, className: cn("flex h-7 items-center gap-2 rounded-md px-2 text-xs transition-colors", active ? "bg-bg-muted text-fg font-medium" : "text-fg-muted hover:bg-bg-muted/60 hover:text-fg"), children: [_jsx(FolderIcon, { className: "size-3 shrink-0" }), f.label] }, f.folder));
                }) }))] }));
}
