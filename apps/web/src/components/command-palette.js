import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useNavigate } from "@tanstack/react-router";
import { useSession } from "@/lib/auth-client";
import { CheckCircle2, Inbox, KeyRound, Mail, Plus, Bot, Settings, Webhook, } from "lucide-react";
import { useEffect, useState } from "react";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, } from "@/components/ui/command";
import { api } from "@/lib/api";
/**
 * Global Command-K palette — Linear-style jump bar. Opens with ⌘K / Ctrl+K.
 * Surfaces navigation, quick actions (create inbox, approve next), and inbox
 * jumping. Inbox list is fetched lazily on first open.
 */
export function CommandPalette({ open, onOpenChange }) {
    const navigate = useNavigate();
    const { data: session } = useSession();
    const [inboxes, setInboxes] = useState([]);
    const role = session?.user?.role ?? "member";
    const isAdmin = role === "owner" || role === "admin";
    useEffect(() => {
        if (open) {
            api.get("/v1/inboxes").then((r) => setInboxes(r.items)).catch(() => { });
        }
    }, [open, inboxes]);
    useEffect(() => {
        const handler = (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "k") {
                e.preventDefault();
                onOpenChange(!open);
            }
        };
        window.addEventListener("keydown", handler);
        return () => window.removeEventListener("keydown", handler);
    }, [open, onOpenChange]);
    const go = (path) => {
        onOpenChange(false);
        navigate({ to: path });
    };
    return (_jsxs(CommandDialog, { open: open, onOpenChange: onOpenChange, children: [_jsx(CommandInput, { placeholder: "Type a command or search\u2026" }), _jsxs(CommandList, { children: [_jsx(CommandEmpty, { children: "No results found." }), _jsxs(CommandGroup, { heading: "Actions", children: [_jsxs(CommandItem, { onSelect: () => go("/inbox/new"), children: [_jsx(Plus, {}), "Create inbox"] }), _jsxs(CommandItem, { onSelect: async () => {
                                    onOpenChange(false);
                                    const res = await api.post("/v1/approvals").catch(() => null);
                                    if (!res) {
                                        navigate({ to: "/approvals" });
                                    }
                                    else {
                                        navigate({ to: "/approvals" });
                                    }
                                }, children: [_jsx(CheckCircle2, {}), "Review pending approvals"] })] }), _jsx(CommandSeparator, {}), _jsx(CommandGroup, { heading: "Jump to inbox", children: inboxes.slice(0, 8).map((inbox) => (_jsxs(CommandItem, { value: `inbox ${inbox.email_address} ${inbox.display_name ?? ""}`, onSelect: () => go(`/mail/${inbox.id}`), children: [_jsx(Mail, {}), _jsxs("div", { className: "flex flex-col", children: [_jsx("span", { className: "text-fg", children: inbox.display_name ?? inbox.email_address }), _jsx("span", { className: "text-xs text-fg-subtle", children: inbox.email_address })] })] }, inbox.id))) }), _jsx(CommandSeparator, {}), _jsxs(CommandGroup, { heading: "Navigate", children: [_jsxs(CommandItem, { onSelect: () => go("/mail"), children: [_jsx(Inbox, {}), "All mail"] }), _jsxs(CommandItem, { onSelect: () => go("/approvals"), children: [_jsx(CheckCircle2, {}), "Approvals"] }), _jsxs(CommandItem, { onSelect: () => go("/settings"), children: [_jsx(Settings, {}), "Settings"] })] }), isAdmin && (_jsxs(_Fragment, { children: [_jsx(CommandSeparator, {}), _jsxs(CommandGroup, { heading: "Admin", children: [_jsxs(CommandItem, { onSelect: () => go("/admin/users"), children: [_jsx(Bot, {}), "Users"] }), _jsxs(CommandItem, { onSelect: () => go("/admin/agents"), children: [_jsx(Bot, {}), "Agents"] }), _jsxs(CommandItem, { onSelect: () => go("/admin/domains"), children: [_jsx(Bot, {}), "Domains"] }), _jsxs(CommandItem, { onSelect: () => go("/admin/keys"), children: [_jsx(KeyRound, {}), "API keys"] }), _jsxs(CommandItem, { onSelect: () => go("/admin/webhooks"), children: [_jsx(Webhook, {}), "Webhooks"] }), _jsxs(CommandItem, { onSelect: () => go("/admin/billing"), children: [_jsx(Settings, {}), "Billing"] })] })] }))] })] }));
}
