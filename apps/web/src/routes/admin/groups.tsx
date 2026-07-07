import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export const Route = createFileRoute("/admin/groups")({
  component: GroupsAdminView,
});

interface Group {
  id: string;
  name: string;
  email_address: string | null;
  distribution_mode: string;
  member_count: number;
}

function GroupsAdminView() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);

  const { data } = useQuery({
    queryKey: ["groups"],
    queryFn: () => api.get<{ items: Group[] }>("/v1/admin/groups"),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/admin/groups/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["groups"] });
      toast.success("Group deleted");
    },
  });

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Users className="size-4" />
        <h1 className="text-sm font-semibold">Mail Groups</h1>
        <Button size="sm" className="ml-auto" onClick={() => setCreating(true)}>
          <Plus className="size-3.5" /> New group
        </Button>
      </header>

      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl space-y-2 p-4">
          {data?.items.map((g) => (
            <div key={g.id} className="rounded-lg border border-border bg-bg-subtle p-3">
              <div className="flex items-center gap-2">
                <div className="flex size-8 items-center justify-center rounded-md bg-bg-muted">
                  <Users className="size-4 text-warning" />
                </div>
                <div className="flex-1">
                  <div className="text-sm font-medium">{g.name}</div>
                  <div className="text-xs text-fg-subtle">{g.email_address ?? "—"}</div>
                </div>
                <Badge variant={g.distribution_mode === "forward" ? "outline" : "accent"}>
                  {g.distribution_mode}
                </Badge>
                <Badge variant="outline">{g.member_count} members</Badge>
                <Button variant="ghost" size="icon-sm" onClick={() => deleteMutation.mutate(g.id)}>
                  <Trash2 className="size-3.5 text-danger" />
                </Button>
              </div>
            </div>
          ))}
          {data?.items.length === 0 && <p className="py-10 text-center text-sm text-fg-subtle">No groups yet</p>}
        </div>
      </ScrollArea>

      <CreateGroupDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function CreateGroupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [emailAddr, setEmailAddr] = useState("");
  const [mode, setMode] = useState("shared");

  const { data: domains } = useQuery({
    queryKey: ["domains"],
    queryFn: () => api.get<{ items: { id: string; name: string }[] }>("/v1/admin/domains"),
  });
  const { data: users } = useQuery({
    queryKey: ["admin-users"],
    queryFn: () => api.get<{ items: { id: string; email: string; name: string | null }[] }>("/v1/admin/users"),
  });

  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);

  const create = async () => {
    const defaultDomain = domains?.items?.find((d) => d)?.id;
    if (!defaultDomain || !name || !emailAddr) return;
    await api.post("/v1/admin/groups", {
      name,
      email_address: emailAddr,
      domain_id: defaultDomain,
      distribution_mode: mode,
      members: selectedMembers.map((uid) => ({ user_id: uid, role: "member" })),
    });
    toast.success("Group created");
    queryClient.invalidateQueries({ queryKey: ["groups"] });
    onClose();
    setName(""); setEmailAddr(""); setSelectedMembers([]);
  };

  const toggleMember = (uid: string) =>
    setSelectedMembers((cur) => (cur.includes(uid) ? cur.filter((x) => x !== uid) : [...cur, uid]));

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Create mail group</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="label">Group name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Support Team" />
          </div>
          <div>
            <label className="label">Email address</label>
            <Input value={emailAddr} onChange={(e) => setEmailAddr(e.target.value)} placeholder="team@mail.example.com" />
          </div>
          <div>
            <label className="label">Distribution mode</label>
            <select className="input" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="shared">Shared — collaborative inbox</option>
              <option value="forward">Forward — copies to each member's mailbox</option>
              <option value="both">Both — shared inbox + forward copies</option>
            </select>
          </div>
          <div>
            <label className="label">Members</label>
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2">
              {users?.items.map((u) => (
                <label key={u.id} className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={selectedMembers.includes(u.id)}
                    onChange={() => toggleMember(u.id)}
                    className="accent-accent"
                  />
                  <span>{u.name ?? u.email}</span>
                  <span className="text-fg-subtle">{u.email}</span>
                </label>
              ))}
              {users?.items.length === 0 && <span className="text-xs text-fg-subtle">No users available</span>}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={create} disabled={!name || !emailAddr}>Create</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
