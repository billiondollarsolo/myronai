import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, ChevronDown, Globe, KeyRound, RefreshCw, XCircle } from "lucide-react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
export function DomainsAdminView() {
    const { data } = useQuery({
        queryKey: ["domains"],
        queryFn: () => api.get("/v1/admin/domains"),
    });
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(Globe, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Domains & deliverability" })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl space-y-4 p-4", children: [_jsxs(Card, { children: [_jsx(CardHeader, { children: _jsx(CardTitle, { children: "Outbound provider" }) }), _jsxs(CardContent, { children: [_jsxs("p", { className: "text-sm text-fg-muted", children: ["Configured via ", _jsx("code", { children: "DEFAULT_OUTBOUND_PROVIDER" }), ". Per-domain override below. Supports Resend, Postmark, Mailgun, SendGrid, Brevo, AWS SES, SMTP relay, Cloudflare, Log."] }), _jsx("div", { className: "mt-2", children: _jsx(Badge, { variant: "accent", children: import.meta.env.VITE_PROVIDER ?? "log" }) })] })] }), data?.items.map((d) => _jsx(DomainCard, { domain: d }, d.id)), data?.items.length === 0 && (_jsx(Card, { children: _jsx(CardContent, { className: "py-10 text-center text-sm text-fg-subtle", children: "No domains configured." }) }))] }) })] }));
}
function DnsStatus({ ok, label }) {
    return (_jsxs("span", { className: "inline-flex items-center gap-1", children: [ok ? _jsx(CheckCircle2, { className: "size-3.5 text-success" }) : _jsx(XCircle, { className: "size-3.5 text-danger" }), _jsx("span", { className: "text-xs", children: label })] }));
}
function DomainCard({ domain }) {
    const [records, setRecords] = useState(null);
    const [checking, setChecking] = useState(false);
    const verify = async () => {
        setChecking(true);
        try {
            await api.post(`/v1/admin/domains/${domain.id}/verify-dns`);
            toast.success("DNS check updated");
        }
        catch {
            toast.error("DNS check failed");
        }
        finally {
            setChecking(false);
        }
    };
    const loadRecords = async () => {
        const r = await api.get(`/v1/admin/domains/${domain.id}/records`);
        setRecords(r.records);
    };
    return (_jsxs(Card, { children: [_jsx(CardHeader, { children: _jsxs("div", { className: "flex items-center gap-2", children: [_jsx(CardTitle, { className: "font-mono", children: domain.name }), domain.is_default && _jsx(Badge, { variant: "accent", children: "default" }), _jsx(Badge, { variant: "outline", children: domain.outbound_provider })] }) }), _jsxs(CardContent, { className: "space-y-3", children: [_jsxs("div", { className: "flex items-center gap-3 text-sm", children: [_jsx(DnsStatus, { ok: domain.spf_ok, label: "SPF" }), _jsx(DnsStatus, { ok: domain.dkim_ok, label: "DKIM" }), _jsx(DnsStatus, { ok: domain.dmarc_ok, label: "DMARC" }), _jsxs(Button, { variant: "secondary", size: "sm", className: "ml-auto", onClick: verify, disabled: checking, children: [_jsx(RefreshCw, { className: `size-3.5 ${checking ? "animate-spin" : ""}` }), " Verify DNS"] })] }), _jsxs("button", { className: "label flex items-center gap-1 hover:text-fg", onClick: loadRecords, children: [_jsx(ChevronDown, { className: "size-3" }), " Show DNS records"] }), records && (_jsx("div", { className: "space-y-2 animate-fade-in", children: ["spf", "dkim", "dmarc"].map((k) => (_jsxs("div", { className: "rounded-md border border-border bg-bg p-2", children: [_jsxs("div", { className: "mb-1 flex items-center gap-2", children: [_jsx(DnsStatus, { ok: k === "spf" ? domain.spf_ok : k === "dkim" ? domain.dkim_ok : domain.dmarc_ok, label: `${k.toUpperCase()} (TXT)` }), _jsx("code", { className: "text-xxs text-fg-subtle", children: records[k].host }), _jsx("button", { className: "ml-auto text-xxs text-accent hover:underline", onClick: () => navigator.clipboard.writeText(records[k].value), children: "copy" })] }), _jsx("code", { className: "block break-all font-mono text-xxs text-fg-muted", children: records[k].value })] }, k))) })), _jsx(CatchAllConfig, { domainId: domain.id }), _jsx(DomainConfig, { domain: domain })] })] }));
}
const PROVIDERS = ["log", "resend", "ses", "postmark", "mailgun", "sendgrid", "brevo", "smtp", "cloudflare"];
/** Edit outbound provider, Return-Path domain, and rotate DKIM keys. */
function DomainConfig({ domain }) {
    const queryClient = useQueryClient();
    const [provider, setProvider] = useState(domain.outbound_provider);
    const [returnPath, setReturnPath] = useState(domain.return_path_domain ?? "");
    const [saving, setSaving] = useState(false);
    const [rotating, setRotating] = useState(false);
    const save = async () => {
        setSaving(true);
        try {
            await api.patch(`/v1/admin/domains/${domain.id}`, {
                outbound_provider: provider,
                return_path_domain: returnPath || null,
            });
            toast.success("Domain updated — re-verify DNS to reflect the new provider's SPF include.");
            queryClient.invalidateQueries({ queryKey: ["domains"] });
        }
        catch {
            toast.error("Failed to update domain");
        }
        finally {
            setSaving(false);
        }
    };
    const rotateDkim = async () => {
        if (!confirm("Rotate DKIM keypair? You'll need to publish a new DNS record. The old selector stays valid for the grace period."))
            return;
        setRotating(true);
        try {
            const r = await api.post(`/v1/admin/domains/${domain.id}/rotate-dkim`);
            toast.success(`DKIM rotated → selector ${r.new_selector}. Publish the new record; old (${r.previous_selector}) valid ${r.grace_days}d.`);
            queryClient.invalidateQueries({ queryKey: ["domains"] });
        }
        catch {
            toast.error("DKIM rotation failed");
        }
        finally {
            setRotating(false);
        }
    };
    return (_jsxs("div", { className: "space-y-2 rounded-md border border-border bg-bg p-2", children: [_jsxs("div", { className: "label flex items-center gap-1", children: [_jsx(KeyRound, { className: "size-3" }), " Outbound provider & deliverability"] }), _jsxs("div", { className: "grid grid-cols-2 gap-2", children: [_jsxs("div", { children: [_jsx("label", { className: "text-xxs text-fg-subtle", children: "Provider" }), _jsx("select", { className: "input h-7 text-xs", value: provider, onChange: (e) => setProvider(e.target.value), children: PROVIDERS.map((p) => _jsx("option", { value: p, children: p }, p)) })] }), _jsxs("div", { children: [_jsx("label", { className: "text-xxs text-fg-subtle", children: "Return-Path / bounce domain (optional)" }), _jsx(Input, { className: "h-7 text-xs", value: returnPath, onChange: (e) => setReturnPath(e.target.value), placeholder: "bounce.example.com" })] })] }), _jsxs("div", { className: "flex gap-2", children: [_jsx(Button, { size: "sm", variant: "secondary", onClick: save, disabled: saving, children: "Save" }), _jsxs(Button, { size: "sm", variant: "ghost", onClick: rotateDkim, disabled: rotating, children: [_jsx(RefreshCw, { className: `size-3.5 ${rotating ? "animate-spin" : ""}` }), " Rotate DKIM"] })] })] }));
}
/** Catch-all: select which inbox receives unmatched addresses for this domain. */
function CatchAllConfig({ domainId }) {
    const { data: inboxes } = useQuery({
        queryKey: ["inboxes-for-catchall"],
        queryFn: () => api.get("/v1/inboxes"),
    });
    const [catchAll, setCatchAll] = useState("");
    const [saving, setSaving] = useState(false);
    const save = async () => {
        setSaving(true);
        try {
            await api.post(`/v1/admin/domains/${domainId}/catch-all`, { inbox_id: catchAll || null });
            toast.success("Catch-all updated");
        }
        catch {
            toast.error("Failed to set catch-all");
        }
        finally {
            setSaving(false);
        }
    };
    return (_jsxs("div", { className: "rounded-md border border-border bg-bg p-2", children: [_jsx("label", { className: "label", children: "Catch-all inbox (receives unmatched addresses)" }), _jsxs("div", { className: "mt-1 flex gap-2", children: [_jsxs("select", { className: "input h-7 flex-1 text-xs", value: catchAll, onChange: (e) => setCatchAll(e.target.value), children: [_jsx("option", { value: "", children: "No catch-all (reject unknown)" }), inboxes?.items.map((i) => (_jsx("option", { value: i.id, children: i.display_name ?? i.email_address }, i.id)))] }), _jsx(Button, { size: "sm", variant: "secondary", onClick: save, disabled: saving, children: "Set" })] })] }));
}
