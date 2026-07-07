import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock, Edit3, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatRelativeTime } from "@/lib/utils";

export const Route = createFileRoute("/approvals/")({
  component: ApprovalsView,
});

interface ApprovalRequest {
  id: string;
  policy_id: string | null;
  agent_id: string | null;
  draft_id: string | null;
  action_type: string;
  payload: { to?: string[]; subject?: string; text?: string; html?: string };
  status: string;
  reason: string | null;
  created_at: string;
  expires_at: string | null;
}

interface Draft {
  id: string;
  inbox_id: string;
  agent_id: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string | null;
  html: string | null;
  state: string;
  reply_to_message_id: string | null;
  expires_at: string | null;
  created_at: string;
}

function ApprovalsView() {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Draft | null>(null);

  const { data } = useQuery({
    queryKey: ["approvals"],
    queryFn: () => api.get<{ items: ApprovalRequest[] }>("/v1/approvals?status=pending"),
    refetchInterval: 10_000,
  });

  const drafts = useQuery({
    queryKey: ["drafts", "pending"],
    queryFn: () => Promise.all(
      (data?.items ?? []).map((r) =>
        r.draft_id ? api.get<Draft>(`/v1/drafts/${r.draft_id}`).catch(() => null) : Promise.resolve(null),
      ),
    ),
    enabled: !!data,
  });

  const draftMap = new Map<string, Draft>(
    (drafts.data ?? []).filter((d): d is Draft => !!d).map((d) => [d.id, d]),
  );

  const approveMutation = useMutation({
    mutationFn: ({ draftId, edits }: { draftId: string; edits?: Partial<Draft> }) =>
      api.post(`/v1/drafts/${draftId}/approve`, edits ?? {}),
    onSuccess: () => {
      toast.success("Approved and sent");
      queryClient.invalidateQueries({ queryKey: ["approvals"] });
      queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
    onError: (err) => toast.error("Approval failed", { description: err instanceof Error ? err.message : undefined }),
  });

  const rejectMutation = useMutation({
    mutationFn: ({ draftId, reason }: { draftId: string; reason?: string }) =>
      api.post(`/v1/drafts/${draftId}/reject`, reason ? { reason } : {}),
    onSuccess: () => {
      toast.success("Rejected");
      queryClient.invalidateQueries({ queryKey: ["approvals"] });
      queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
    onError: (err) => toast.error("Reject failed", { description: err instanceof Error ? err.message : undefined }),
  });

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <CheckCircle2 className="size-4 text-warning" />
        <h1 className="text-sm font-semibold">Approvals</h1>
        <Badge variant="warning">{data?.items.length ?? 0} pending</Badge>
      </header>

      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl p-4">
          {data?.items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-20 text-center">
              <CheckCircle2 className="size-8 text-success" />
              <p className="text-sm font-medium">All caught up</p>
              <p className="text-xs text-fg-subtle">No agent actions waiting for approval.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {data?.items.map((req) => {
                const draft = req.draft_id ? draftMap.get(req.draft_id) : null;
                return (
                  <li key={req.id} className="rounded-lg border border-border bg-bg-subtle p-3">
                    <div className="mb-2 flex items-center gap-2">
                      <Badge variant="warning">Pending</Badge>
                      <Badge variant="outline">{req.action_type}</Badge>
                      {draft?.agent_id && <Badge variant="accent">Agent</Badge>}
                      <span className="ml-auto flex items-center gap-1 text-xxs text-fg-subtle">
                        <Clock className="size-3" />
                        {formatRelativeTime(req.created_at)}
                        {req.expires_at && <span>· expires {formatRelativeTime(req.expires_at)}</span>}
                      </span>
                    </div>

                    <div className="mb-2">
                      <div className="text-sm font-medium">{draft?.subject ?? req.payload.subject ?? "(no subject)"}</div>
                      <div className="text-xs text-fg-subtle">to {(draft?.to ?? req.payload.to ?? []).join(", ")}</div>
                    </div>

                    {draft?.text && (
                      <pre className="mb-3 max-h-32 overflow-hidden whitespace-pre-wrap rounded-md border border-border bg-bg p-2 text-xs text-fg-muted">
                        {draft.text}
                      </pre>
                    )}

                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => approveMutation.mutate({ draftId: req.draft_id! })}
                        disabled={approveMutation.isPending}
                      >
                        <CheckCircle2 className="size-3.5" />
                        Approve & send
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => draft && setEditing(draft)}>
                        <Edit3 className="size-3.5" />
                        Edit & send
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => rejectMutation.mutate({ draftId: req.draft_id! })}
                      >
                        <XCircle className="size-3.5" />
                        Reject
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </ScrollArea>

      <EditDialog
        draft={editing}
        onClose={() => setEditing(null)}
        onSave={async (edits) => {
          if (!editing) return;
          await api.post(`/v1/drafts/${editing.id}/edit`, edits);
          approveMutation.mutate({ draftId: editing.id });
          setEditing(null);
        }}
      />
    </div>
  );
}

function EditDialog({
  draft,
  onClose,
  onSave,
}: {
  draft: Draft | null;
  onClose: () => void;
  onSave: (edits: Partial<Draft>) => void;
}) {
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");

  // Re-seed the form when a different draft is opened (not during render — that
  // fights the user's edits and can loop under Strict Mode).
  useEffect(() => {
    if (draft) {
      setTo(draft.to.join(", "));
      setSubject(draft.subject);
      setText(draft.text ?? "");
    }
  }, [draft?.id]);

  return (
    <Dialog open={!!draft} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit before sending</DialogTitle>
        </DialogHeader>
        {draft && (
          <div className="space-y-2">
            <div>
              <label className="label">To</label>
              <Input value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            <div>
              <label className="label">Subject</label>
              <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
            </div>
            <div>
              <label className="label">Body</label>
              <Textarea value={text} onChange={(e) => setText(e.target.value)} className="min-h-48" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button size="sm" onClick={() => onSave({ to: to.split(",").map((s) => s.trim()), subject, text })}>
                Save & approve
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
