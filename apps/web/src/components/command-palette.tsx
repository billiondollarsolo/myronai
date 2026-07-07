import { useNavigate } from "@tanstack/react-router";
import { useSession } from "@/lib/auth-client";
import {
  CheckCircle2,
  Inbox,
  KeyRound,
  Mail,
  Plus,
  Bot,
  Settings,
  Webhook,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { api } from "@/lib/api";

/**
 * Global Command-K palette — Linear-style jump bar. Opens with ⌘K / Ctrl+K.
 * Surfaces navigation, quick actions (create inbox, approve next), and inbox
 * jumping. Inbox list is fetched lazily on first open.
 */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const { data: session } = useSession();
  const [inboxes, setInboxes] = useState<{ id: string; email_address: string; display_name: string | null }[]>([]);
  const role = (session?.user as { role?: string } | undefined)?.role ?? "member";
  const isAdmin = role === "owner" || role === "admin";

  useEffect(() => {
    if (open) {
      api.get<{ items: typeof inboxes }>("/v1/inboxes").then((r) => setInboxes(r.items)).catch(() => {});
    }
  }, [open, inboxes]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onOpenChange]);

  const go = (path: string) => {
    onOpenChange(false);
    navigate({ to: path });
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Type a command or search…" />
      <CommandList>
        <CommandEmpty>No results found.</CommandEmpty>

        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => go("/inbox/new")}>
            <Plus />
            Create inbox
          </CommandItem>
          <CommandItem
            onSelect={async () => {
              onOpenChange(false);
              const res = await api.post<{ id: string; state: string }>("/v1/approvals").catch(() => null);
              if (!res) {
                navigate({ to: "/approvals" });
              } else {
                navigate({ to: "/approvals" });
              }
            }}
          >
            <CheckCircle2 />
            Review pending approvals
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Jump to inbox">
          {inboxes.slice(0, 8).map((inbox) => (
            <CommandItem key={inbox.id} value={`inbox ${inbox.email_address} ${inbox.display_name ?? ""}`} onSelect={() => go(`/mail/${inbox.id}`)}>
              <Mail />
              <div className="flex flex-col">
                <span className="text-fg">{inbox.display_name ?? inbox.email_address}</span>
                <span className="text-xs text-fg-subtle">{inbox.email_address}</span>
              </div>
            </CommandItem>
          ))}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Navigate">
          <CommandItem onSelect={() => go("/mail")}>
            <Inbox />
            All mail
          </CommandItem>
          <CommandItem onSelect={() => go("/approvals")}>
            <CheckCircle2 />
            Approvals
          </CommandItem>
          <CommandItem onSelect={() => go("/settings")}>
            <Settings />
            Settings
          </CommandItem>
        </CommandGroup>

        {isAdmin && (
          <>
            <CommandSeparator />

            <CommandGroup heading="Admin">
          <CommandItem onSelect={() => go("/admin/users")}><Bot />Users</CommandItem>
          <CommandItem onSelect={() => go("/admin/agents")}><Bot />Agents</CommandItem>
          <CommandItem onSelect={() => go("/admin/domains")}><Bot />Domains</CommandItem>
          <CommandItem onSelect={() => go("/admin/keys")}><KeyRound />API keys</CommandItem>
          <CommandItem onSelect={() => go("/admin/webhooks")}><Webhook />Webhooks</CommandItem>
          <CommandItem onSelect={() => go("/admin/billing")}><Settings />Billing</CommandItem>
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
