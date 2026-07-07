import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const Route = createFileRoute("/inbox/new")({
  component: NewInbox,
});

function NewInbox() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [type, setType] = useState("shared");
  const [localPart, setLocalPart] = useState("");
  const [domainId, setDomainId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [forwarding, setForwarding] = useState("");

  const { data: domains } = useQuery({
    queryKey: ["domains"],
    queryFn: () => api.get<{ items: { id: string; name: string }[] }>("/v1/admin/domains"),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string; email_address: string }>("/v1/inboxes", {
        local_part: localPart || undefined,
        domain_id: domainId || undefined,
        display_name: displayName || undefined,
        forwarding_to: forwarding ? forwarding.split(",").map((s) => s.trim()) : undefined,
      }),
    onSuccess: (inbox) => {
      toast.success(`Inbox created: ${inbox.email_address}`);
      queryClient.invalidateQueries({ queryKey: ["inboxes"] });
      navigate({ to: "/mail/$inboxId/$folder", params: { inboxId: inbox.id, folder: "inbox" } });
    },
    onError: (err) => toast.error("Failed to create inbox", { description: err instanceof Error ? err.message : undefined }),
  });

  return (
    <div className="flex-1 overflow-auto p-6">
      <div className="mx-auto max-w-lg">
        <h1 className="mb-4 text-lg font-semibold">Create mailbox</h1>
        <Card>
          <CardHeader>
            <CardTitle>New mailbox</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {/* Type selector */}
            <div>
              <label className="label">Type</label>
              <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="shared">Shared (collaborative)</option>
                <option value="personal">Personal (your own)</option>
                <option value="group">Group (distribution list / shared inbox)</option>
                <option value="agent">Agent (for AI agent service accounts)</option>
              </select>
              <p className="mt-1 text-xs text-fg-subtle">
                {type === "shared" && "Multiple users can read and reply from this mailbox."}
                {type === "personal" && "A private mailbox just for you."}
                {type === "group" && "Creates a group with distribution list or shared inbox. Configure members after creation."}
                {type === "agent" && "A mailbox for an AI agent. An API key is auto-generated. Use Admin → Agents instead for full setup."}
              </p>
            </div>
            {/* Domain selector */}
            <div>
              <label className="label">Domain</label>
              <select className="input" value={domainId} onChange={(e) => setDomainId(e.target.value)}>
                <option value="">Default domain</option>
                {domains?.items.map((d) => (
                  <option key={d.id} value={d.id}>@{d.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Local part (leave blank for random)</label>
              <Input placeholder="e.g. support or alice" value={localPart} onChange={(e) => setLocalPart(e.target.value)} />
            </div>
            <div>
              <label className="label">Display name (optional)</label>
              <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </div>
            {type !== "group" && (
              <div>
                <label className="label">Forward to (comma-separated, optional)</label>
                <Input value={forwarding} onChange={(e) => setForwarding(e.target.value)} placeholder="alice@example.com, bob@example.com" />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={() => navigate({ to: "/mail" })}>Cancel</Button>
              <Button onClick={() => createMutation.mutate()} disabled={createMutation.isPending}>Create</Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
