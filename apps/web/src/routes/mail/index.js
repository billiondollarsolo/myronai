import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Mail } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
export const Route = createFileRoute("/mail/")({
    beforeLoad: async () => {
        const r = await api.get("/v1/inboxes").catch(() => null);
        if (r?.items?.length) {
            // Personal rows are scoped to the logged-in user server-side, so this
            // is "my own inbox" — falling back to the first available otherwise.
            const personal = r.items.find((i) => i.type === "personal");
            const target = personal ?? r.items[0];
            throw redirect({ to: "/mail/$inboxId/$folder", params: { inboxId: target.id, folder: "inbox" } });
        }
    },
    component: MailIndex,
});
function MailIndex() {
    return (_jsx("div", { className: "flex flex-1 items-center justify-center", children: _jsxs("div", { className: "flex flex-col items-center gap-3 text-center", children: [_jsx("div", { className: "flex size-12 items-center justify-center rounded-lg bg-bg-muted text-fg-subtle", children: _jsx(Mail, { className: "size-5" }) }), _jsx("h2", { className: "text-base font-semibold", children: "No mailboxes yet" }), _jsx("p", { className: "max-w-xs text-sm text-fg-muted", children: "Create your first inbox to start sending and receiving agent email." }), _jsx(Button, { asChild: true, children: _jsx(Link, { to: "/inbox/new", children: "Create inbox" }) })] }) }));
}
