import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Mail } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/mail/")({
  beforeLoad: async () => {
    const r = await api.get<{ items: { id: string; type: string }[] }>("/v1/inboxes").catch(() => null);
    if (r?.items?.length) {
      // Personal rows are scoped to the logged-in user server-side, so this
      // is "my own inbox" — falling back to the first available otherwise.
      const personal = r.items.find((i) => i.type === "personal");
      const target = personal ?? r.items[0];
      throw redirect({ to: "/mail/$inboxId/$folder", params: { inboxId: target!.id, folder: "inbox" } });
    }
  },
  component: MailIndex,
});

function MailIndex() {
  return (
    <div className="flex flex-1 items-center justify-center">
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="flex size-12 items-center justify-center rounded-lg bg-bg-muted text-fg-subtle">
          <Mail className="size-5" />
        </div>
        <h2 className="text-base font-semibold">No mailboxes yet</h2>
        <p className="max-w-xs text-sm text-fg-muted">
          Create your first inbox to start sending and receiving agent email.
        </p>
        <Button asChild>
          <Link to="/inbox/new">Create inbox</Link>
        </Button>
      </div>
    </div>
  );
}
