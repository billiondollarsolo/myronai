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
  const [tab, setTab] = useState<"admin_auth" | "message_api">("admin_auth");

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <ScrollText className="size-4" />
        <h1 className="text-sm font-semibold">Audit Log</h1>
        {/* Tabs */}
        <div className="ml-auto flex gap-1">
          <button
            className={cn("rounded-md px-3 py-1 text-xs font-medium transition-colors", tab === "admin_auth" ? "bg-bg-muted text-fg" : "text-fg-subtle hover:text-fg")}
            onClick={() => setTab("admin_auth")}
          >
            Admin & Auth
          </button>
          <button
            className={cn("rounded-md px-3 py-1 text-xs font-medium transition-colors", tab === "message_api" ? "bg-bg-muted text-fg" : "text-fg-subtle hover:text-fg")}
            onClick={() => setTab("message_api")}
          >
            Message & API
          </button>
        </div>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl p-4">
          {tab === "admin_auth" ? <AdminAuthTab /> : <MessageApiTab />}
        </div>
      </ScrollArea>
    </div>
  );
}

function AdminAuthTab() {
  const { data } = useQuery({
    queryKey: ["audit"],
    queryFn: () => api.get<{
      items: {
        id: string;
        actor_type: string;
        actor_id: string | null;
        action: string;
        target_type: string | null;
        target_id: string | null;
        created_at: string;
        metadata: Record<string, unknown>;
        ip: string | null;
      }[];
    }>("/v1/admin/audit?limit=200"),
  });

  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-border text-left text-xs text-fg-subtle">
          <th className="pb-2 font-medium">Time</th>
          <th className="pb-2 font-medium">Actor</th>
          <th className="pb-2 font-medium">Action</th>
          <th className="pb-2 font-medium">Target</th>
          <th className="pb-2 font-medium">IP</th>
        </tr>
      </thead>
      <tbody>
        {data?.items.map((e) => (
          <tr key={e.id} className="border-b border-border/50">
            <td className="py-2 text-xs text-fg-subtle">{new Date(e.created_at).toLocaleString()}</td>
            <td className="py-2"><Badge variant="outline" className="text-xxs">{e.actor_type}</Badge></td>
            <td className="py-2 font-mono text-xs">{e.action}</td>
            <td className="py-2 text-xs text-fg-muted">{e.target_type ? `${e.target_type}:${e.target_id?.slice(0, 8)}` : "—"}</td>
            <td className="py-2 text-xs text-fg-subtle">{e.ip ?? "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MessageApiTab() {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery({
    queryKey: ["audit-settings"],
    queryFn: () => api.get<{
      message_events_enabled: boolean;
      api_access_log_enabled: boolean;
      message_event_retention_days: number;
      api_access_retention_days: number;
    }>("/v1/admin/audit-settings"),
  });

  const { data: events } = useQuery({
    queryKey: ["events"],
    queryFn: () => api.get<{
      items: {
        id: number;
        category: string;
        event_type: string;
        actor_type: string | null;
        target_type: string | null;
        created_at: string;
        metadata: Record<string, unknown>;
      }[];
    }>("/v1/admin/events?limit=100"),
    enabled: settings?.message_events_enabled || settings?.api_access_log_enabled,
  });

  const toggleMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch("/v1/admin/audit-settings", body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["audit-settings"] });
      queryClient.invalidateQueries({ queryKey: ["events"] });
      toast.success("Audit settings updated");
    },
  });

  const enabled = settings?.message_events_enabled || settings?.api_access_log_enabled;

  return (
    <div className="space-y-4">
      {/* Settings */}
      <div className="rounded-lg border border-border bg-bg-subtle p-4">
        <h3 className="mb-3 text-sm font-semibold">Event Logging</h3>
        <p className="mb-3 text-xs text-fg-muted">
          High-volume message and API access events are stored in a separate log with retention limits.
          Enable per-category below. Default: off.
        </p>
        <div className="space-y-2">
          <ToggleRow
            label="Message events"
            description="Log every message sent/received/replied"
            enabled={settings?.message_events_enabled ?? false}
            onToggle={() => toggleMutation.mutate({ message_events_enabled: !settings?.message_events_enabled })}
          />
          <ToggleRow
            label="API access log"
            description="Log every API key authentication"
            enabled={settings?.api_access_log_enabled ?? false}
            onToggle={() => toggleMutation.mutate({ api_access_log_enabled: !settings?.api_access_log_enabled })}
          />
        </div>
        {(settings?.message_events_enabled || settings?.api_access_log_enabled) && (
          <div className="mt-3 flex gap-4 text-xs text-fg-subtle">
            <span>Message retention: {settings?.message_event_retention_days ?? 90} days</span>
            <span>API access retention: {settings?.api_access_retention_days ?? 30} days</span>
          </div>
        )}
      </div>

      {/* Events (only shown if enabled) */}
      {enabled ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-fg-subtle">
              <th className="pb-2 font-medium">Time</th>
              <th className="pb-2 font-medium">Category</th>
              <th className="pb-2 font-medium">Event</th>
              <th className="pb-2 font-medium">Actor</th>
            </tr>
          </thead>
          <tbody>
            {events?.items.map((e) => (
              <tr key={e.id} className="border-b border-border/50">
                <td className="py-2 text-xs text-fg-subtle">{new Date(e.created_at).toLocaleString()}</td>
                <td className="py-2"><Badge variant="outline" className="text-xxs">{e.category}</Badge></td>
                <td className="py-2 font-mono text-xs">{e.event_type}</td>
                <td className="py-2 text-xs text-fg-muted">{e.actor_type ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="py-10 text-center text-sm text-fg-subtle">
          Message & API event logging is disabled. Enable above to start capturing.
        </div>
      )}
    </div>
  );
}

function ToggleRow({ label, description, enabled, onToggle }: { label: string; description: string; enabled: boolean; onToggle: () => void }) {
  return (
    <div className="flex items-center justify-between">
      <div>
        <div className="text-sm font-medium">{label}</div>
        <div className="text-xs text-fg-subtle">{description}</div>
      </div>
      <Button variant="ghost" size="sm" onClick={onToggle}>
        {enabled ? <ToggleRight className="size-5 text-success" /> : <ToggleLeft className="size-5 text-fg-subtle" />}
      </Button>
    </div>
  );
}

export function BillingView() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["usage"],
    queryFn: () => api.get<{ plan: unknown; metrics: { metric: string; used: number; limit: number | null; pct: number }[] }>("/v1/admin/usage"),
  });
  const { data: plan } = useQuery({
    queryKey: ["plan"],
    queryFn: () =>
      api.get<{
        plan: {
          name: string;
          monthly_inboxes_limit: number | null;
          monthly_messages_limit: number | null;
          monthly_storage_mb: number | null;
        } | null;
      }>("/v1/admin/plan"),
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

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Receipt className="size-4" />
        <h1 className="text-sm font-semibold">Billing & usage</h1>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl space-y-3 p-4">
          <div className="rounded-lg border border-border bg-bg-subtle p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Plan</h2>
              {!editing ? (
                <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>Edit</Button>
              ) : (
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
                  <Button size="sm" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>Save</Button>
                </div>
              )}
            </div>
            {editing ? (
              <div className="grid grid-cols-2 gap-2">
                <div><label className="label">Name</label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
                <div><label className="label">Inboxes/mo (blank=∞)</label><Input type="number" value={inboxes} onChange={(e) => setInboxes(e.target.value)} /></div>
                <div><label className="label">Messages/mo (blank=∞)</label><Input type="number" value={messages} onChange={(e) => setMessages(e.target.value)} /></div>
                <div><label className="label">Storage MB (blank=∞)</label><Input type="number" value={storage} onChange={(e) => setStorage(e.target.value)} /></div>
              </div>
            ) : (
              <div className="space-y-1 text-sm">
                <div>Name: <span className="font-medium">{plan?.plan?.name ?? "no plan"}</span></div>
                <div>Inboxes: <span className="font-medium">{plan?.plan?.monthly_inboxes_limit ?? "∞"}</span></div>
                <div>Messages: <span className="font-medium">{plan?.plan?.monthly_messages_limit ?? "∞"}</span></div>
                <div>Storage: <span className="font-medium">{plan?.plan?.monthly_storage_mb ? `${plan.plan.monthly_storage_mb} MB` : "∞"}</span></div>
              </div>
            )}
          </div>

          {data?.metrics.map((m) => (
            <div key={m.metric} className="rounded-lg border border-border bg-bg-subtle p-3">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-sm font-medium">{m.metric}</span>
                <span className="text-xs text-fg-muted">{m.used} / {m.limit ?? "∞"}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-bg-muted">
                <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.min(m.pct, 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

export function KeysView() {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["api_keys"],
    queryFn: () =>
      api.get<{
        items: {
          id: string;
          name: string;
          prefix: string;
          role: string | null;
          inbox_ids: string[] | null;
          agent_id: string | null;
          expires_at: string | null;
          last_used_at: string | null;
          created_at: string;
          rate_limit_per_minute: number | null;
          ip_allow_list: string[] | null;
        }[];
      }>("/v1/api_keys"),
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/api_keys/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["api_keys"] });
      toast.success("Key revoked");
    },
  });

  const rotateMutation = useMutation({
    mutationFn: (id: string) => api.post<{ key: string; grace_hours: number }>(`/v1/api_keys/${id}/rotate`),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["api_keys"] });
      setCreatedKey(r.key);
      toast.success(`Key rotated — old key valid for ${r.grace_hours}h`);
    },
  });

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <KeyRound className="size-4" />
        <h1 className="text-sm font-semibold">API keys</h1>
        <Button size="sm" className="ml-auto" onClick={() => setShowCreate(true)}>
          <Plus className="size-3.5" /> New key
        </Button>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl p-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-fg-subtle">
                <th className="pb-2 font-medium">Name</th>
                <th className="pb-2 font-medium">Prefix</th>
                <th className="pb-2 font-medium">Role</th>
                <th className="pb-2 font-medium">Rate limit</th>
                <th className="pb-2 font-medium">Last used</th>
                <th className="pb-2 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((k) => (
                <tr key={k.id} className="border-b border-border/50">
                  <td className="py-2 font-medium">{k.name}</td>
                  <td className="py-2"><code className="text-xxs text-fg-subtle">{k.prefix}</code></td>
                  <td className="py-2">{k.role && <Badge variant="outline" className="text-xxs">{k.role}</Badge>}</td>
                  <td className="py-2 text-xs text-fg-muted">{k.rate_limit_per_minute ? `${k.rate_limit_per_minute}/min` : "—"}</td>
                  <td className="py-2 text-xs text-fg-subtle">{k.last_used_at ? new Date(k.last_used_at).toLocaleDateString() : "never"}</td>
                  <td className="py-2 text-right">
                    <Button variant="ghost" size="sm" onClick={() => rotateMutation.mutate(k.id)} disabled={rotateMutation.isPending}>Rotate</Button>
                    <Button variant="ghost" size="sm" className="text-danger" onClick={() => revokeMutation.mutate(k.id)} disabled={revokeMutation.isPending}>Revoke</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data?.items.length === 0 && (
            <p className="py-10 text-center text-sm text-fg-subtle">No API keys yet. Create one to get started.</p>
          )}
        </div>
      </ScrollArea>

      {showCreate && <CreateKeyDialog onClose={() => setShowCreate(false)} onCreated={(key) => setCreatedKey(key)} />}
      {createdKey && (
        <Dialog open={!!createdKey} onOpenChange={(o) => !o && setCreatedKey(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>API key created</DialogTitle></DialogHeader>
            <p className="text-sm text-fg-muted">Copy your key now — it won't be shown again.</p>
            <code className="block break-all rounded-md bg-bg-muted p-2 font-mono text-xs">{createdKey}</code>
            <Button onClick={() => navigator.clipboard.writeText(createdKey)}>Copy</Button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function CreateKeyDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (key: string) => void }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("reader");
  const [rateLimit, setRateLimit] = useState("");
  const [ipAllow, setIpAllow] = useState("");
  const [expiresAt, setExpiresAt] = useState("");

  const create = async () => {
    const r = await api.post<{
      key: string;
    }>("/v1/api_keys", {
      name,
      role,
      rate_limit_per_minute: rateLimit ? Number(rateLimit) : null,
      ip_allow_list: ipAllow ? ipAllow.split(",").map((s) => s.trim()).filter(Boolean) : null,
      expires_at: expiresAt || null,
    });
    onClose();
    onCreated(r.key);
  };

  return (
    <Dialog open={true} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>New API key</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="label">Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Production agent" />
          </div>
          <div>
            <label className="label">Role preset</label>
            <select className="input" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="reader">reader (read-only)</option>
              <option value="sender">sender (send + read)</option>
              <option value="agent">agent (drafts, no direct send)</option>
              <option value="admin">admin (all scopes)</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="label">Rate limit /min (optional)</label>
              <Input type="number" value={rateLimit} onChange={(e) => setRateLimit(e.target.value)} placeholder="60" />
            </div>
            <div>
              <label className="label">Expires (optional)</label>
              <Input type="datetime-local" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label">IP allow list (comma-separated, optional)</label>
            <Input value={ipAllow} onChange={(e) => setIpAllow(e.target.value)} placeholder="10.0.0.0/8, 192.168.1.1" />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={create} disabled={!name}>Create key</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function WebhooksView() {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["webhooks"],
    queryFn: () =>
      api.get<{
        items: { id: string; url: string; events: string[]; status: string; created_at: string }[];
      }>("/v1/webhooks"),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/webhooks/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["webhooks"] });
      toast.success("Webhook deleted");
    },
  });

  const toggleStatus = async (id: string, current: string) => {
    await api.patch(`/v1/webhooks/${id}`, { status: current === "active" ? "disabled" : "active" });
    queryClient.invalidateQueries({ queryKey: ["webhooks"] });
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Webhook className="size-4" />
        <h1 className="text-sm font-semibold">Webhooks</h1>
        <Button size="sm" className="ml-auto" onClick={() => setShowCreate(true)}>
          <Plus className="size-3.5" /> New webhook
        </Button>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl space-y-3 p-4">
          {data?.items.map((w) => (
            <div key={w.id} className="rounded-lg border border-border bg-bg-subtle p-3">
              <div className="flex items-center gap-2">
                <code className="truncate text-sm">{w.url}</code>
                <Badge variant={w.status === "active" ? "accent" : "outline"} className="text-xxs">{w.status}</Badge>
                <Button variant="ghost" size="sm" className="ml-auto" onClick={() => toggleStatus(w.id, w.status)}>
                  {w.status === "active" ? "Disable" : "Enable"}
                </Button>
                <Button variant="ghost" size="sm" className="text-danger" onClick={() => deleteMutation.mutate(w.id)}>Delete</Button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {w.events.map((e) => (
                  <Badge key={e} variant="outline" className="text-xxs font-mono">{e}</Badge>
                ))}
              </div>
            </div>
          ))}
          {data?.items.length === 0 && (
            <p className="py-10 text-center text-sm text-fg-subtle">No webhooks configured.</p>
          )}
        </div>
      </ScrollArea>

      {showCreate && <CreateWebhookDialog onClose={() => setShowCreate(false)} onCreated={(s) => setCreatedSecret(s)} />}
      {createdSecret && (
        <Dialog open={!!createdSecret} onOpenChange={(o) => !o && setCreatedSecret(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Webhook secret</DialogTitle></DialogHeader>
            <p className="text-sm text-fg-muted">Signing secret — copy now. Used to verify payloads (HMAC-SHA256).</p>
            <code className="block break-all rounded-md bg-bg-muted p-2 font-mono text-xs">{createdSecret}</code>
            <Button onClick={() => navigator.clipboard.writeText(createdSecret)}>Copy</Button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

const WEBHOOK_EVENTS = [
  "message.received", "message.sent", "message.delivered", "message.bounced",
  "message.complained", "message.rejected", "draft.pending_approval", "draft.approved",
  "draft.rejected", "draft.expired", "draft.sent", "thread.created", "thread.updated",
];

function CreateWebhookDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (secret: string) => void }) {
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["message.received", "message.sent"]);

  const toggle = (e: string) =>
    setEvents((cur) => (cur.includes(e) ? cur.filter((x) => x !== e) : [...cur, e]));

  const create = async () => {
    const r = await api.post<{ secret: string }>("/v1/webhooks", { url, events });
    onClose();
    onCreated(r.secret);
  };

  return (
    <Dialog open={true} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>New webhook</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="label">Endpoint URL</label>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-app.com/hooks/myronai" />
          </div>
          <div>
            <label className="label">Events</label>
            <div className="grid grid-cols-2 gap-1 rounded-md border border-border p-2">
              {WEBHOOK_EVENTS.map((e) => (
                <label key={e} className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={events.includes(e)} onChange={() => toggle(e)} />
                  <span className="font-mono">{e}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={create} disabled={!url || events.length === 0}>Create</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PoliciesView() {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);

  const { data } = useQuery({
    queryKey: ["policies"],
    queryFn: () =>
      api.get<{
        items: {
          id: string;
          name: string;
          scope: string;
          default_effect: string;
          is_active: boolean;
          auto_reject_after_minutes: number | null;
          rules: { conditions: { field: string; op: string; value: unknown }[]; effect: string; reason?: string }[];
        }[];
      }>("/v1/policies"),
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.patch(`/v1/policies/${id}`, { is_active: !isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["policies"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/policies/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["policies"] });
      toast.success("Policy deleted");
    },
  });

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Shield className="size-4" />
        <h1 className="text-sm font-semibold">Approval policies</h1>
        <Button size="sm" className="ml-auto" onClick={() => setShowCreate(true)}>
          <Plus className="size-3.5" /> New policy
        </Button>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl space-y-3 p-4">
          {data?.items.map((p) => (
            <div key={p.id} className="rounded-lg border border-border bg-bg-subtle p-3">
              <div className="flex items-center gap-2">
                <span className="font-medium">{p.name}</span>
                <Badge variant="outline" className="text-xxs">{p.scope}</Badge>
                <Badge variant={p.default_effect === "deny" ? "outline" : p.default_effect === "allow" ? "accent" : "outline"} className="text-xxs">
                  default: {p.default_effect}
                </Badge>
                {!p.is_active && <Badge variant="outline" className="text-xxs">inactive</Badge>}
                <Button variant="ghost" size="sm" className="ml-auto" onClick={() => toggleMutation.mutate({ id: p.id, isActive: p.is_active })}>
                  {p.is_active ? "Disable" : "Enable"}
                </Button>
                <Button variant="ghost" size="sm" className="text-danger" onClick={() => deleteMutation.mutate(p.id)}>Delete</Button>
              </div>
              {p.auto_reject_after_minutes && (
                <p className="mt-1 text-xxs text-fg-subtle">Auto-reject after {p.auto_reject_after_minutes}min</p>
              )}
              <div className="mt-2 space-y-1">
                {p.rules.map((r, i) => (
                  <div key={i} className="rounded border border-border/50 bg-bg p-1.5 text-xs">
                    <span className="font-mono text-fg-muted">
                      {r.effect === "require_approval" ? "⛔ approve" : r.effect === "allow" ? "✅ allow" : "🚫 deny"}
                    </span>
                    {" "}
                    <span className="text-fg-subtle">
                      when {r.conditions.length === 0 ? "(no conditions)" : r.conditions.map((c) => `${c.field} ${c.op} ${String(c.value)}`).join(" AND ")}
                    </span>
                    {r.reason && <span className="text-fg-subtle"> — {r.reason}</span>}
                  </div>
                ))}
                {p.rules.length === 0 && <p className="text-xxs text-fg-subtle">No rules — falls through to default effect.</p>}
              </div>
            </div>
          ))}
          {data?.items.length === 0 && (
            <p className="py-10 text-center text-sm text-fg-subtle">No policies. Without one, all agent sends fall through to the default effect.</p>
          )}
        </div>
      </ScrollArea>
      {showCreate && <CreatePolicyDialog onClose={() => setShowCreate(false)} />}
    </div>
  );
}

function CreatePolicyDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [defaultEffect, setDefaultEffect] = useState<"require_approval" | "allow" | "deny">("require_approval");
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

  return (
    <Dialog open={true} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>New approval policy</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="label">Policy name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Default org policy" />
          </div>
          <div>
            <label className="label">Default effect (when no rule matches)</label>
            <select className="input" value={defaultEffect} onChange={(e) => setDefaultEffect(e.target.value as "require_approval" | "allow" | "deny")}>
              <option value="require_approval">require_approval</option>
              <option value="allow">allow</option>
              <option value="deny">deny</option>
            </select>
          </div>
          <div>
            <label className="label">Auto-reject after (minutes, optional)</label>
            <Input type="number" value={autoReject} onChange={(e) => setAutoReject(e.target.value)} placeholder="60" />
          </div>
          <p className="text-xs text-fg-subtle">Rules can be added via the API after creation. This form sets the name + default behavior.</p>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={create} disabled={!name}>Create</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Suppressions (bounce / complaint list) ─────────────────────────────────
export function SuppressionsView() {
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [filter, setFilter] = useState("");

  const { data } = useQuery({
    queryKey: ["suppressions"],
    queryFn: () =>
      api.get<{
        items: {
          id: string;
          recipient_email: string;
          reason: string;
          provider: string | null;
          source: string;
          expires_at: string | null;
          created_at: string;
        }[];
      }>("/v1/admin/suppressions"),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/admin/suppressions/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["suppressions"] });
      toast.success("Suppression removed");
    },
  });

  const items = (data?.items ?? []).filter((s) =>
    !filter || s.recipient_email.includes(filter) || s.reason.includes(filter),
  );

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Ban className="size-4" />
        <h1 className="text-sm font-semibold">Suppressions</h1>
        <Input
          className="ml-auto h-7 w-48 text-xs"
          placeholder="Filter email or reason…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="size-3.5" /> Add</Button>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl p-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-fg-subtle">
                <th className="pb-2 font-medium">Recipient</th>
                <th className="pb-2 font-medium">Reason</th>
                <th className="pb-2 font-medium">Source</th>
                <th className="pb-2 font-medium">Expires</th>
                <th className="pb-2 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id} className="border-b border-border/50">
                  <td className="py-2 font-mono text-xs">{s.recipient_email}</td>
                  <td className="py-2"><Badge variant="outline" className="text-xxs">{s.reason}</Badge></td>
                  <td className="py-2 text-xs text-fg-subtle">{s.source}{s.provider ? ` (${s.provider})` : ""}</td>
                  <td className="py-2 text-xs text-fg-subtle">{s.expires_at ? new Date(s.expires_at).toLocaleString() : "permanent"}</td>
                  <td className="py-2 text-right">
                    <Button variant="ghost" size="sm" className="text-danger" onClick={() => deleteMutation.mutate(s.id)}>Remove</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {items.length === 0 && (
            <p className="py-10 text-center text-sm text-fg-subtle">No suppressed recipients. Bounces and complaints from your provider will appear here automatically.</p>
          )}
        </div>
      </ScrollArea>
      {showAdd && <AddSuppressionDialog onClose={() => setShowAdd(false)} />}
    </div>
  );
}

function AddSuppressionDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState<"hard_bounce" | "soft_bounce" | "complaint" | "manual" | "spam">("manual");

  const create = async () => {
    await api.post("/v1/admin/suppressions", { recipient_email: email, reason });
    queryClient.invalidateQueries({ queryKey: ["suppressions"] });
    toast.success("Suppression added");
    onClose();
  };

  return (
    <Dialog open={true} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Suppress a recipient</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="label">Recipient email</label>
            <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="spammy@bad-actor.com" />
          </div>
          <div>
            <label className="label">Reason</label>
            <select className="input" value={reason} onChange={(e) => setReason(e.target.value as "hard_bounce" | "soft_bounce" | "complaint" | "manual" | "spam")}>
              <option value="manual">manual (admin block)</option>
              <option value="hard_bounce">hard_bounce (permanent)</option>
              <option value="soft_bounce">soft_bounce (cooldown)</option>
              <option value="complaint">complaint (unsubscribe/spam)</option>
              <option value="spam">spam</option>
            </select>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={create} disabled={!email}>Add</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Org Settings ───────────────────────────────────────────────────────────
export function OrgSettingsView() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["org-settings"],
    queryFn: () =>
      api.get<{
        retention: { default_days: number | null };
        notifications: Record<string, unknown>;
      }>("/v1/admin/org-settings"),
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

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Settings className="size-4" />
        <h1 className="text-sm font-semibold">Org settings</h1>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-2xl space-y-4 p-4">
          <div className="rounded-lg border border-border bg-bg-subtle p-4">
            <h2 className="mb-2 text-sm font-semibold">Message retention</h2>
            <p className="mb-3 text-xs text-fg-muted">
              Default number of days to keep messages for inboxes without a per-inbox policy.
              Blank = keep forever. The housekeeping worker sweeps expired threads every minute.
            </p>
            <label className="label">Default retention (days)</label>
            <div className="flex gap-2">
              <Input type="number" value={defaultDays} onChange={(e) => setDefaultDays(e.target.value)} placeholder="blank = forever" />
              <Button onClick={save}>Save</Button>
            </div>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}

// ── DMARC reports ───────────────────────────────────────────────────────────
export function DmarcReportsView() {
  const { data } = useQuery({
    queryKey: ["dmarc-reports"],
    queryFn: () =>
      api.get<{
        items: {
          id: string;
          domain: string;
          reporting_org: string | null;
          begin_date: string | null;
          end_date: string | null;
          total_messages: number;
          passed_spf: number;
          passed_dkim: number;
          failed: number;
          received_at: string;
        }[];
      }>("/v1/admin/dmarc-reports"),
  });

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <FileBarChart className="size-4" />
        <h1 className="text-sm font-semibold">DMARC reports</h1>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-4xl p-4">
          <p className="mb-4 text-xs text-fg-subtle">
            Aggregate (rua) reports received for your domains. These show who is sending mail
            on your behalf and whether it passes SPF/DKIM. Reports are captured automatically
            when mailed to your <code>dmarc@</code> / <code>rua@</code> addresses.
          </p>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-fg-subtle">
                <th className="pb-2 font-medium">Domain</th>
                <th className="pb-2 font-medium">Reporter</th>
                <th className="pb-2 font-medium">Period</th>
                <th className="pb-2 font-medium text-right">Total</th>
                <th className="pb-2 font-medium text-right">SPF✓</th>
                <th className="pb-2 font-medium text-right">DKIM✓</th>
                <th className="pb-2 font-medium text-right">Failed</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((r) => (
                <tr key={r.id} className="border-b border-border/50">
                  <td className="py-2 font-mono text-xs">{r.domain}</td>
                  <td className="py-2 text-xs text-fg-muted">{r.reporting_org ?? "—"}</td>
                  <td className="py-2 text-xxs text-fg-subtle">
                    {r.begin_date ? new Date(r.begin_date).toLocaleDateString() : "—"}
                    {r.end_date ? ` → ${new Date(r.end_date).toLocaleDateString()}` : ""}
                  </td>
                  <td className="py-2 text-right text-xs">{r.total_messages}</td>
                  <td className="py-2 text-right text-xs text-success">{r.passed_spf}</td>
                  <td className="py-2 text-right text-xs text-success">{r.passed_dkim}</td>
                  <td className="py-2 text-right text-xs">
                    {r.failed > 0 ? <span className="text-danger">{r.failed}</span> : <span className="text-fg-subtle">0</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data?.items.length === 0 && (
            <p className="py-10 text-center text-sm text-fg-subtle">
              No DMARC reports yet. Configure a <code>rua=mailto:dmarc@yourdomain.com</code> record
              and reporters (Google, Yahoo, etc.) will begin sending aggregate reports.
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
