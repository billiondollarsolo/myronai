import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Plus, Shield, Trash2, UserPlus, Users as UsersIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/admin/users")({
  component: UsersView,
});

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  role: string;
  agent_roles: { agent_id: string; role: string }[];
  createdAt: string;
}

function UsersView() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [inviting, setInviting] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-users"],
    queryFn: () => api.get<{ items: UserRow[] }>("/v1/admin/users"),
  });

  const { data: agents } = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<{ items: { id: string; name: string }[] }>("/v1/agents"),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/admin/users/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      toast.success("User deleted");
    },
  });

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <UsersIcon className="size-4" />
        <h1 className="text-sm font-semibold">Users</h1>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setInviting(true)}>
            <Plus className="size-3.5" />
            Invite link
          </Button>
          <Button size="sm" onClick={() => setCreating(true)}>
            <UserPlus className="size-3.5" />
            Add user
          </Button>
        </div>
      </header>

      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl p-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-fg-subtle">
                <th className="pb-2 font-medium">Name</th>
                <th className="pb-2 font-medium">Email</th>
                <th className="pb-2 font-medium">Role</th>
                <th className="pb-2 font-medium">Agent access</th>
                <th className="pb-2"></th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((u) => (
                <UserRow key={u.id} user={u} agents={agents?.items ?? []} onDelete={() => deleteMutation.mutate(u.id)} />
              ))}
            </tbody>
          </table>
          {data?.items.length === 0 && <p className="py-10 text-center text-sm text-fg-subtle">No users</p>}
        </div>
      </ScrollArea>

      <CreateUserDialog open={creating} onClose={() => setCreating(false)} />
      <InviteDialog open={inviting} onClose={() => setInviting(false)} />
    </div>
  );
}

function UserRow({
  user,
  agents,
  onDelete,
}: {
  user: UserRow;
  agents: { id: string; name: string }[];
  onDelete: () => void;
}) {
  const queryClient = useQueryClient();
  const [assigning, setAssigning] = useState(false);

  const setRole = async (role: string) => {
    await api.patch(`/v1/admin/users/${user.id}`, { role });
    queryClient.invalidateQueries({ queryKey: ["admin-users"] });
    toast.success(`Role set to ${role}`);
  };

  return (
    <tr className="border-b border-border/50">
      <td className="py-2.5 font-medium">{user.name ?? "—"}</td>
      <td className="py-2.5 text-fg-muted">{user.email}</td>
      <td className="py-2.5">
        <select
          className="input h-7 w-28 text-xs"
          value={user.role}
          onChange={(e) => setRole(e.target.value)}
        >
          <option value="owner">owner</option>
          <option value="admin">admin</option>
          <option value="member">member</option>
        </select>
      </td>
      <td className="py-2.5">
        <div className="flex flex-wrap gap-1">
          {user.agent_roles.length === 0 && user.role === "member" && (
            <span className="text-xs text-fg-subtle">No agent access</span>
          )}
          {(user.role === "admin" || user.role === "owner") && <Badge variant="accent">All agents</Badge>}
          {user.agent_roles.map((ar) => {
            const agent = agents.find((a) => a.id === ar.agent_id);
            return (
              <Badge key={ar.agent_id} variant="outline" className="text-xxs">
                <Bot className="size-2.5" />
                {agent?.name ?? ar.agent_id.slice(0, 8)} · {ar.role}
              </Badge>
            );
          })}
          {user.role === "member" && (
            <button className="text-xxs text-accent hover:underline" onClick={() => setAssigning(true)}>
              + assign
            </button>
          )}
        </div>
      </td>
      <td className="py-2.5 text-right">
        <Button variant="ghost" size="icon-sm" onClick={onDelete}>
          <Trash2 className="size-3.5 text-danger" />
        </Button>
      </td>
      <AssignAgentDialog
        open={assigning}
        onClose={() => setAssigning(false)}
        userId={user.id}
        agents={agents}
        existing={user.agent_roles.map((a) => a.agent_id)}
      />
    </tr>
  );
}

function CreateUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("member");

  const create = async () => {
    await api.post("/v1/admin/users", { email, name, password, role });
    toast.success("User created");
    queryClient.invalidateQueries({ queryKey: ["admin-users"] });
    onClose();
    setEmail(""); setName(""); setPassword(""); setRole("member");
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Create user</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><label className="label">Name</label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div><label className="label">Email</label><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div><label className="label">Temporary password</label><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          <div>
            <label className="label">Role</label>
            <select className="input" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="member">member</option>
              <option value="admin">admin</option>
              <option value="owner">owner</option>
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={create} disabled={!email || !name || password.length < 8}>Create</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);

  const generate = async () => {
    const res = await api.post<{ invite_url: string }>("/v1/admin/users/invite", { email, role });
    setInviteUrl(res.invite_url);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { onClose(); setInviteUrl(null); } }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Generate invite link</DialogTitle></DialogHeader>
        {!inviteUrl ? (
          <div className="space-y-3">
            <div><label className="label">Email</label><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div>
              <label className="label">Role</label>
              <select className="input" value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="member">member</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button onClick={generate} disabled={!email}>Generate</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-fg-muted">Share this link (valid 7 days):</p>
            <div className="flex items-center gap-2 rounded-md border border-border bg-bg p-2">
              <code className="flex-1 truncate text-xs">{inviteUrl}</code>
              <Button variant="ghost" size="sm" onClick={() => { navigator.clipboard.writeText(inviteUrl); toast.success("Copied"); }}>Copy</Button>
            </div>
            <Button onClick={() => { onClose(); setInviteUrl(null); }}>Done</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AssignAgentDialog({
  open, onClose, userId, agents, existing,
}: {
  open: boolean; onClose: () => void; userId: string;
  agents: { id: string; name: string }[]; existing: string[];
}) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState("");
  const [role, setRole] = useState("viewer");

  const assign = async () => {
    if (!selected) return;
    await api.post(`/v1/admin/users/${userId}/agent-roles`, { agent_id: selected, role });
    toast.success("Agent access granted");
    queryClient.invalidateQueries({ queryKey: ["admin-users"] });
    onClose();
    setSelected("");
  };

  const available = agents.filter((a) => !existing.includes(a.id));

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Assign agent access</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="label">Agent</label>
            <select className="input" value={selected} onChange={(e) => setSelected(e.target.value)}>
              <option value="">Select agent…</option>
              {available.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Access level</label>
            <select className="input" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="viewer">viewer — read-only</option>
              <option value="approver">approver — approve/reject drafts</option>
              <option value="agent_admin">agent_admin — full manage</option>
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={assign} disabled={!selected}>Assign</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
