import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState, useRef, useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Bot, Check, ChevronDown, Inbox, User, Users } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
/**
 * Mailbox switcher dropdown. Shows all mailboxes the user can access, grouped
 * by type (Personal, Agent, Shared/Groups). Selecting one navigates to it.
 */
export function MailboxSwitcher({ currentInboxId }) {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    const navigate = useNavigate();
    const { data } = useQuery({
        queryKey: ["mailboxes-for-switcher"],
        queryFn: () => api.get("/v1/inboxes"),
    });
    // Close on outside click
    useEffect(() => {
        const handler = (e) => {
            if (ref.current && !ref.current.contains(e.target))
                setOpen(false);
        };
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, []);
    const mailboxes = data?.items ?? [];
    const current = mailboxes.find((m) => m.id === currentInboxId);
    const personal = mailboxes.filter((m) => m.type === "personal");
    const agents = mailboxes.filter((m) => m.type === "agent");
    const others = mailboxes.filter((m) => m.type === "shared" || m.type === "group");
    const select = (id) => {
        setOpen(false);
        navigate({ to: "/mail/$inboxId", params: { inboxId: id } });
    };
    const typeIcon = (type) => {
        if (type === "personal")
            return _jsx(User, { className: "size-3 text-accent" });
        if (type === "agent")
            return _jsx(Bot, { className: "size-3 text-accent" });
        if (type === "group")
            return _jsx(Users, { className: "size-3 text-warning" });
        return _jsx(Inbox, { className: "size-3 text-fg-subtle" });
    };
    return (_jsxs("div", { ref: ref, className: "relative", children: [_jsxs("button", { onClick: () => setOpen((v) => !v), className: "flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-bg-muted/60", children: [_jsxs("div", { className: "flex min-w-0 flex-1 flex-col", children: [_jsx("span", { className: "truncate text-sm font-semibold", children: current?.display_name ?? current?.email_address ?? "Select…" }), current?.email_address && _jsx("span", { className: "truncate text-xxs text-fg-subtle", children: current.email_address })] }), _jsx(ChevronDown, { className: cn("size-3.5 shrink-0 text-fg-subtle transition-transform", open && "rotate-180") })] }), open && (_jsxs("div", { className: "absolute left-0 right-0 top-full z-50 mt-1 max-h-80 overflow-y-auto rounded-md border border-border bg-bg-subtle shadow-lg", children: [personal.length > 0 && _jsx(Group, { label: "Personal", items: personal, currentId: currentInboxId, onSelect: select, typeIcon: typeIcon }), agents.length > 0 && _jsx(Group, { label: "Agents", items: agents, currentId: currentInboxId, onSelect: select, typeIcon: typeIcon }), others.length > 0 && _jsx(Group, { label: "Shared & Groups", items: others, currentId: currentInboxId, onSelect: select, typeIcon: typeIcon }), mailboxes.length === 0 && _jsx("div", { className: "p-3 text-center text-xs text-fg-subtle", children: "No mailboxes" })] }))] }));
}
function Group({ label, items, currentId, onSelect, typeIcon, }) {
    return (_jsxs("div", { className: "py-1", children: [_jsx("div", { className: "px-2 pb-0.5 text-xxs font-semibold uppercase tracking-wider text-fg-subtle", children: label }), items.map((m) => (_jsxs("button", { onClick: () => onSelect(m.id), className: cn("flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm transition-colors hover:bg-bg-muted", m.id === currentId && "bg-bg-muted"), children: [typeIcon(m.type), _jsxs("div", { className: "min-w-0 flex-1", children: [_jsx("div", { className: "truncate", children: m.display_name ?? m.email_address }), _jsx("div", { className: "truncate text-xxs text-fg-subtle", children: m.email_address })] }), m.id === currentId && _jsx(Check, { className: "size-3.5 shrink-0 text-accent" })] }, m.id)))] }));
}
