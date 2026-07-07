import { createFileRoute, useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/utils";
import { useState } from "react";
import { toast } from "sonner";
import { Send } from "lucide-react";

export const Route = createFileRoute("/mail/$inboxId/$folder/$threadId")({
  component: ThreadView,
});

interface ScannerResult {
  scanner: string;
  verdict: "spam" | "virus" | null;
  score?: number;
  action?: "reject" | "flag";
  labels?: string[];
}

interface MessageItem {
  id: string;
  from: string;
  to: string[];
  subject: string;
  text_body: string | null;
  html_body: string | null;
  extracted_text: string | null;
  direction: string;
  verdict: "spam" | "blocked" | "unauthenticated" | null;
  scanner_results: ScannerResult[] | null;
  created_at: string;
}

function ThreadView() {
  const { inboxId, threadId } = useParams({ from: "/mail/$inboxId/$folder/$threadId" });
  const [reply, setReply] = useState("");
  const [showRaw, setShowRaw] = useState(false);

  const { data: thread } = useQuery({
    queryKey: ["thread", threadId],
    queryFn: () =>
      api.get<{ id: string; subject: string; participants: string[]; messages: MessageItem[] }>(
        `/v1/threads/${threadId}`,
      ),
    refetchInterval: 15_000,
  });

  const send = async (all: boolean) => {
    if (!reply.trim()) return;
    const original = thread?.messages?.[thread.messages.length - 1];
    if (!original) {
      toast.error("Message not loaded yet");
      return;
    }
    try {
      const path = all ? "reply-all" : "reply";
      await api.post(`/v1/messages/${original.id}/${path}`, { text: reply });
      setReply("");
      toast.success(all ? "Reply-all queued" : "Reply queued");
    } catch (err) {
      toast.error("Failed to send reply", { description: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex h-12 items-center justify-between border-b border-border px-4">
        <h2 className="truncate text-sm font-semibold">{thread?.subject ?? "…"}</h2>
        <Button variant="ghost" size="sm" onClick={() => setShowRaw((v) => !v)}>
          {showRaw ? "Clean" : "Raw"}
        </Button>
      </div>

      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl p-4">
          {thread?.messages.map((m) => (
            <div key={m.id} className="mb-6">
              <div className="mb-2 flex items-center gap-2">
                <Avatar className="size-7">
                  <AvatarFallback name={m.from} />
                </Avatar>
                <div className="flex flex-col">
                  <span className="text-sm font-medium">{m.from}</span>
                  <span className="text-xxs text-fg-subtle">to {m.to.join(", ")}</span>
                </div>
                <span className="ml-auto text-xxs text-fg-subtle">{formatRelativeTime(m.created_at)}</span>
                {m.direction === "outbound" && <Badge variant="accent">Sent</Badge>}
                {m.verdict && <Badge variant="danger">{m.verdict}</Badge>}
              </div>
              {m.verdict && m.scanner_results?.length ? (
                <div className="mb-2 flex flex-wrap items-center gap-1 text-xxs text-fg-subtle">
                  <span className="font-medium text-fg-muted">Why flagged:</span>
                  {m.scanner_results.map((s, i) => (
                    <span
                      key={`${s.scanner}-${i}`}
                      className="rounded border border-border bg-bg-subtle px-1.5 py-0.5"
                    >
                      {s.scanner}
                      {s.labels?.length ? ` · ${s.labels.join(", ")}` : ""}
                      {s.score != null ? ` · ${s.score}` : ""}
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="rounded-md border border-border bg-bg-subtle p-3">
                <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-fg-muted">
                  {(showRaw ? m.text_body : m.extracted_text) ?? m.text_body ?? "(no text body)"}
                </pre>
              </div>
            </div>
          ))}
        </div>
      </ScrollArea>

      <div className="border-t border-border p-3">
        <div className="mx-auto max-w-3xl">
          <Textarea
            placeholder="Reply…"
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            className="min-h-16"
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => send(true)} disabled={!reply.trim()}>
              Reply all
            </Button>
            <Button size="sm" onClick={() => send(false)} disabled={!reply.trim()}>
              <Send className="size-3.5" />
              Send reply
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
