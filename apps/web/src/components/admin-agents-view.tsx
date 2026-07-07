import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface Agent {
  id: string;
  name: string;
  description: string | null;
  status: string;
  default_inbox_id: string | null;
  created_at: string;
}

export function AgentsAdminView() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);

  const { data } = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<{ items: Agent[] }>("/v1/agents"),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/agents/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["agents"] });
      toast.success("Agent deleted");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Bot className="size-4" />
        <h1 className="text-sm font-semibold">Agents</h1>
        <Button size="sm" className="ml-auto" onClick={() => setCreating(true)}>
          <Plus className="size-3.5" />
          New agent
        </Button>
      </header>

      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl space-y-2 p-4">
          {data?.items.map((a) => (
            <div key={a.id} className="rounded-lg border border-border bg-bg-subtle p-3">
              <div className="flex items-center gap-2">
                <div className="flex size-8 items-center justify-center rounded-md bg-bg-muted">
                  <Bot className="size-4 text-accent" />
                </div>
                <div className="flex-1">
                  <div className="text-sm font-medium">{a.name}</div>
                  {a.description && <div className="text-xs text-fg-subtle">{a.description}</div>}
                </div>
                <Badge variant={a.status === "active" ? "success" : a.status === "paused" ? "warning" : "danger"}>
                  {a.status}
                </Badge>
                <Button variant="ghost" size="icon-sm" onClick={() => deleteMutation.mutate(a.id)}>
                  <Trash2 className="size-3.5 text-danger" />
                </Button>
              </div>
            </div>
          ))}
          {data?.items.length === 0 && <p className="py-10 text-center text-sm text-fg-subtle">No agents yet</p>}
        </div>
      </ScrollArea>

      <CreateAgentDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function CreateAgentDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  const create = async () => {
    await api.post("/v1/agents", { name, description });
    toast.success("Agent created");
    queryClient.invalidateQueries({ queryKey: ["agents"] });
    onClose();
    setName(""); setDescription("");
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Create agent</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="label">Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Support Agent" />
          </div>
          <div>
            <label className="label">Description</label>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What does this agent do?" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={create} disabled={!name}>Create</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
