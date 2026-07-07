import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, ChevronDown, Globe, KeyRound, Plus, RefreshCw, XCircle } from "lucide-react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface Domain {
  id: string;
  name: string;
  dkim_selector: string;
  spf_ok: boolean;
  dkim_ok: boolean;
  dmarc_ok: boolean;
  outbound_provider: string;
  is_default: boolean;
  return_path_domain: string | null;
  dns_records: Record<string, unknown>;
}

export function DomainsAdminView() {
  const { data } = useQuery({
    queryKey: ["domains"],
    queryFn: () => api.get<{ items: Domain[] }>("/v1/admin/domains"),
  });

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Globe className="size-4" />
        <h1 className="text-sm font-semibold">Domains & deliverability</h1>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl space-y-4 p-4">
          <Card>
            <CardHeader><CardTitle>Outbound provider</CardTitle></CardHeader>
            <CardContent>
              <p className="text-sm text-fg-muted">
                Configured via <code>DEFAULT_OUTBOUND_PROVIDER</code>. Per-domain override below. Supports Resend, Postmark, Mailgun, SendGrid, Brevo, AWS SES, SMTP relay, Cloudflare, Log.
              </p>
              <div className="mt-2"><Badge variant="accent">{import.meta.env.VITE_PROVIDER ?? "log"}</Badge></div>
            </CardContent>
          </Card>
          {data?.items.map((d) => <DomainCard key={d.id} domain={d} />)}
          {data?.items.length === 0 && (
            <Card><CardContent className="py-10 text-center text-sm text-fg-subtle">No domains configured.</CardContent></Card>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function DnsStatus({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {ok ? <CheckCircle2 className="size-3.5 text-success" /> : <XCircle className="size-3.5 text-danger" />}
      <span className="text-xs">{label}</span>
    </span>
  );
}

function DomainCard({ domain }: { domain: Domain }) {
  const [records, setRecords] = useState<null | { spf: { host: string; value: string }; dkim: { host: string; value: string }; dmarc: { host: string; value: string } }>(null);
  const [checking, setChecking] = useState(false);

  const verify = async () => {
    setChecking(true);
    try {
      await api.post(`/v1/admin/domains/${domain.id}/verify-dns`);
      toast.success("DNS check updated");
    } catch { toast.error("DNS check failed"); }
    finally { setChecking(false); }
  };

  const loadRecords = async () => {
    const r = await api.get<{ records: typeof records }>(`/v1/admin/domains/${domain.id}/records`);
    setRecords(r.records);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle className="font-mono">{domain.name}</CardTitle>
          {domain.is_default && <Badge variant="accent">default</Badge>}
          <Badge variant="outline">{domain.outbound_provider}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-3 text-sm">
          <DnsStatus ok={domain.spf_ok} label="SPF" />
          <DnsStatus ok={domain.dkim_ok} label="DKIM" />
          <DnsStatus ok={domain.dmarc_ok} label="DMARC" />
          <Button variant="secondary" size="sm" className="ml-auto" onClick={verify} disabled={checking}>
            <RefreshCw className={`size-3.5 ${checking ? "animate-spin" : ""}`} /> Verify DNS
          </Button>
        </div>
        <button className="label flex items-center gap-1 hover:text-fg" onClick={loadRecords}>
          <ChevronDown className="size-3" /> Show DNS records
        </button>
        {records && (
          <div className="space-y-2 animate-fade-in">
            {(["spf", "dkim", "dmarc"] as const).map((k) => (
              <div key={k} className="rounded-md border border-border bg-bg p-2">
                <div className="mb-1 flex items-center gap-2">
                  <DnsStatus ok={k === "spf" ? domain.spf_ok : k === "dkim" ? domain.dkim_ok : domain.dmarc_ok} label={`${k.toUpperCase()} (TXT)`} />
                  <code className="text-xxs text-fg-subtle">{records[k].host}</code>
                  <button className="ml-auto text-xxs text-accent hover:underline" onClick={() => navigator.clipboard.writeText(records[k].value)}>copy</button>
                </div>
                <code className="block break-all font-mono text-xxs text-fg-muted">{records[k].value}</code>
              </div>
            ))}
          </div>
        )}

        {/* Catch-all config */}
        <CatchAllConfig domainId={domain.id} />

        {/* Provider / Return-Path / DKIM rotation config */}
        <DomainConfig domain={domain} />
      </CardContent>
    </Card>
  );
}

const PROVIDERS = ["log", "resend", "ses", "postmark", "mailgun", "sendgrid", "brevo", "smtp", "cloudflare"];

/** Edit outbound provider, Return-Path domain, and rotate DKIM keys. */
function DomainConfig({ domain }: { domain: Domain }) {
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
    } catch {
      toast.error("Failed to update domain");
    } finally {
      setSaving(false);
    }
  };

  const rotateDkim = async () => {
    if (!confirm("Rotate DKIM keypair? You'll need to publish a new DNS record. The old selector stays valid for the grace period.")) return;
    setRotating(true);
    try {
      const r = await api.post<{ new_selector: string; new_dns_record: string; previous_selector: string; grace_days: number }>(
        `/v1/admin/domains/${domain.id}/rotate-dkim`,
      );
      toast.success(`DKIM rotated → selector ${r.new_selector}. Publish the new record; old (${r.previous_selector}) valid ${r.grace_days}d.`);
      queryClient.invalidateQueries({ queryKey: ["domains"] });
    } catch {
      toast.error("DKIM rotation failed");
    } finally {
      setRotating(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border border-border bg-bg p-2">
      <div className="label flex items-center gap-1">
        <KeyRound className="size-3" /> Outbound provider & deliverability
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-xxs text-fg-subtle">Provider</label>
          <select className="input h-7 text-xs" value={provider} onChange={(e) => setProvider(e.target.value)}>
            {PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xxs text-fg-subtle">Return-Path / bounce domain (optional)</label>
          <Input className="h-7 text-xs" value={returnPath} onChange={(e) => setReturnPath(e.target.value)} placeholder="bounce.example.com" />
        </div>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" onClick={save} disabled={saving}>Save</Button>
        <Button size="sm" variant="ghost" onClick={rotateDkim} disabled={rotating}>
          <RefreshCw className={`size-3.5 ${rotating ? "animate-spin" : ""}`} /> Rotate DKIM
        </Button>
      </div>
    </div>
  );
}

/** Catch-all: select which inbox receives unmatched addresses for this domain. */
function CatchAllConfig({ domainId }: { domainId: string }) {
  const { data: inboxes } = useQuery({
    queryKey: ["inboxes-for-catchall"],
    queryFn: () => api.get<{ items: { id: string; email_address: string; display_name: string | null }[] }>("/v1/inboxes"),
  });
  const [catchAll, setCatchAll] = useState<string>("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await api.post(`/v1/admin/domains/${domainId}/catch-all`, { inbox_id: catchAll || null });
      toast.success("Catch-all updated");
    } catch { toast.error("Failed to set catch-all"); }
    finally { setSaving(false); }
  };

  return (
    <div className="rounded-md border border-border bg-bg p-2">
      <label className="label">Catch-all inbox (receives unmatched addresses)</label>
      <div className="mt-1 flex gap-2">
        <select className="input h-7 flex-1 text-xs" value={catchAll} onChange={(e) => setCatchAll(e.target.value)}>
          <option value="">No catch-all (reject unknown)</option>
          {inboxes?.items.map((i) => (
            <option key={i.id} value={i.id}>{i.display_name ?? i.email_address}</option>
          ))}
        </select>
        <Button size="sm" variant="secondary" onClick={save} disabled={saving}>Set</Button>
      </div>
    </div>
  );
}
