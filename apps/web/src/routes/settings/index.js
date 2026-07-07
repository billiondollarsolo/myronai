import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MfaSection } from "@/components/mfa-section";
import { ShieldCheck } from "lucide-react";
export const Route = createFileRoute("/settings/")({
    component: SettingsView,
});
function SettingsView() {
    const { data: session } = authClient.useSession();
    const navigate = useNavigate();
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(ShieldCheck, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Settings" })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl space-y-4 p-4", children: [_jsxs(Card, { children: [_jsx(CardHeader, { children: _jsx(CardTitle, { children: "Account" }) }), _jsx(CardContent, { children: _jsxs("div", { className: "flex items-center justify-between", children: [_jsxs("div", { className: "flex flex-col", children: [_jsx("span", { className: "text-sm font-medium", children: session?.user?.name ?? session?.user?.email }), session?.user?.email && _jsx("span", { className: "text-xs text-fg-subtle", children: session.user.email })] }), _jsx(Button, { variant: "secondary", size: "sm", onClick: async () => { await authClient.signOut(); navigate({ to: "/login" }); }, children: "Sign out" })] }) })] }), _jsx(MfaSection, { enabled: false })] }) })] }));
}
