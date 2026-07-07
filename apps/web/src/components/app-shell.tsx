import { Link, Outlet, useRouterState, useNavigate } from "@tanstack/react-router";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Inbox as InboxIcon,
  Moon,
  Send,
  Settings as SettingsIcon,
  ShieldAlert,
  Star,
  Sun,
  Trash2,
  FileEdit,
  Shield,
} from "lucide-react";
import { useState } from "react";
import { CommandPalette } from "./command-palette";
import { Logo } from "./logo";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip";
import { useTheme } from "@/lib/theme";
import { authClient } from "@/lib/auth-client";
import { useMailboxTree, type Mailbox } from "@/lib/use-mailbox-tree";
import { cn } from "@/lib/utils";

const FOLDERS = [
  { folder: "inbox", label: "Inbox", icon: InboxIcon },
  { folder: "sent", label: "Sent", icon: Send },
  { folder: "drafts", label: "Drafts", icon: FileEdit },
  { folder: "starred", label: "Starred", icon: Star },
  { folder: "spam", label: "Spam", icon: ShieldAlert },
  { folder: "trash", label: "Trash", icon: Trash2 },
] as const;

function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={toggle} aria-label="Toggle theme">
            {theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{theme === "dark" ? "Switch to light" : "Switch to dark"}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function AppShell() {
  const [cmdOpen, setCmdOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data: session } = authClient.useSession();
  const navigate = useNavigate();
  const { tree, isLoading } = useMailboxTree();

  const user = session?.user;
  const isAdmin = ((user as { role?: string })?.role ?? "member") === "owner" ||
    ((user as { role?: string })?.role ?? "member") === "admin";

  // Extract active inbox + folder from URL for highlighting
  const mailMatch = pathname.match(/^\/mail\/([^/]+)(?:\/([^/]+))?/);
  const activeInboxId = mailMatch?.[1];
  const activeFolder = mailMatch?.[2] ?? "inbox";

  return (
    <div className="flex h-screen overflow-hidden bg-bg text-fg">
      <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-bg-subtle">
        {/* Brand */}
        <div className="flex h-12 items-center gap-2 px-3">
          <Logo className="size-6" />
          <span className="text-sm font-semibold tracking-tight">MyronAI</span>
        </div>

        {/* Search */}
        <div className="px-2 pb-2">
          <Button variant="secondary" size="sm" className="w-full justify-start gap-2" onClick={() => setCmdOpen(true)}>
            <span className="text-fg-subtle">Search…</span>
            <span className="ml-auto kbd">⌘K</span>
          </Button>
        </div>

        {/* Approvals (global) */}
        <div className="px-2 pb-1">
          <Link
            to="/approvals"
            className={cn(
              "flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors",
              pathname.startsWith("/approvals") ? "bg-bg-muted text-fg" : "text-fg-muted hover:bg-bg-muted/60 hover:text-fg",
            )}
          >
            <CheckCircle2 className="size-4" />
            Approvals
            {tree.totalPending > 0 && (
              <span className="ml-auto inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-[10px] font-bold text-white">
                {tree.totalPending}
              </span>
            )}
          </Link>
        </div>

        <div className="h-px bg-border mx-2 my-1" />

        {/* Scrollable mailbox tree */}
        <div className="flex flex-1 flex-col overflow-y-auto">
          {isLoading ? (
            <div className="px-3 py-2 text-xs text-fg-subtle">Loading…</div>
          ) : (
            <>
              {/* Your Mail — expanded by default */}
              {tree.personal.length > 0 && (
                <MailboxSection
                  label="Your Mail"
                  mailboxes={tree.personal}
                  defaultExpandedIds={tree.personal.length === 1 ? new Set(tree.personal.map((m) => m.id)) : new Set([tree.personal[0]!.id])}
                  activeInboxId={activeInboxId}
                  activeFolder={activeFolder}
                />
              )}

              {/* Agent Mailboxes — collapsed by default */}
              {tree.agents.length > 0 && (
                <div className="py-1">
                  <SectionHeader label="Agent Mailboxes" />
                  {tree.agents.map((group) => (
                    <div key={group.agent.id} className="px-1">
                      {group.mailboxes.map((mb) => (
                        <MailboxNode
                          key={mb.id}
                          mailbox={mb}
                          label={group.agent.name}
                          icon={Bot}
                          defaultExpanded={activeInboxId === mb.id}
                          activeInboxId={activeInboxId}
                          activeFolder={activeFolder}
                          badge={group.pendingCount > 0 ? group.pendingCount : undefined}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}

              {/* Shared & Groups — collapsed by default */}
              {tree.sharedGroups.length > 0 && (
                <MailboxSection
                  label="Shared & Groups"
                  mailboxes={tree.sharedGroups}
                  defaultExpandedIds={new Set()}
                  activeInboxId={activeInboxId}
                  activeFolder={activeFolder}
                />
              )}
            </>
          )}
        </div>

        {/* Admin button + Settings */}
        <div className="border-t border-border px-2 py-1">
          {isAdmin && (
            <Link
              to="/admin"
              className="flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-bg-muted/60 hover:text-fg"
            >
              <Shield className="size-4" />
              Admin
            </Link>
          )}
          <Link
            to="/settings"
            className={cn(
              "flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors",
              pathname.startsWith("/settings") ? "bg-bg-muted text-fg" : "text-fg-muted hover:bg-bg-muted/60 hover:text-fg",
            )}
          >
            <SettingsIcon className="size-4" />
            Settings
          </Link>
        </div>

        {/* User chip */}
        <div className="border-t border-border p-2">
          <div className="flex items-center gap-2 rounded-md px-1.5 py-1">
            <Avatar className="size-7">
              <AvatarFallback name={user?.name ?? user?.email ?? "?"} />
            </Avatar>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-xs font-medium text-fg">{user?.name ?? "User"}</span>
              <span className="truncate text-xxs text-fg-subtle">{user?.email}</span>
            </div>
            <ThemeToggle />
            <Button variant="ghost" size="icon-sm" onClick={async () => { await authClient.signOut(); navigate({ to: "/login" }); }} aria-label="Sign out">
              <span className="text-xxs">⏻</span>
            </Button>
          </div>
        </div>
      </aside>

      <div className="flex flex-1 flex-col overflow-hidden">
        <Outlet />
      </div>

      <CommandPalette open={cmdOpen} onOpenChange={setCmdOpen} />
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────────────────────────

function SectionHeader({ label }: { label: string }) {
  return (
    <div className="px-3 pb-0.5 text-xxs font-semibold uppercase tracking-wider text-fg-subtle">
      {label}
    </div>
  );
}

function MailboxSection({
  label,
  mailboxes,
  defaultExpandedIds,
  activeInboxId,
  activeFolder,
}: {
  label: string;
  mailboxes: Mailbox[];
  defaultExpandedIds: Set<string>;
  activeInboxId: string | undefined;
  activeFolder: string;
}) {
  return (
    <div className="py-1">
      <SectionHeader label={label} />
      <div className="flex flex-col gap-0.5 px-1 pt-0.5">
        {mailboxes.map((mb) => (
          <MailboxNode
            key={mb.id}
            mailbox={mb}
            label={mb.display_name ?? mb.email_address.split("@")[0]!}
            icon={InboxIcon}
            defaultExpanded={defaultExpandedIds.has(mb.id) || activeInboxId === mb.id}
            activeInboxId={activeInboxId}
            activeFolder={activeFolder}
          />
        ))}
      </div>
    </div>
  );
}

function MailboxNode({
  mailbox,
  label,
  icon: Icon,
  defaultExpanded,
  activeInboxId,
  activeFolder,
  badge,
}: {
  mailbox: Mailbox;
  label: string;
  icon: typeof InboxIcon;
  defaultExpanded: boolean;
  activeInboxId: string | undefined;
  activeFolder: string;
  badge?: number;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const isActiveMailbox = activeInboxId === mailbox.id;

  return (
    <div>
      <button
        className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left text-sm transition-colors hover:bg-bg-muted/60"
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? <ChevronDown className="size-3 shrink-0 text-fg-subtle" /> : <ChevronRight className="size-3 shrink-0 text-fg-subtle" />}
        <Icon className={cn("size-4 shrink-0", isActiveMailbox ? "text-accent" : "text-fg-muted")} />
        <span className={cn("min-w-0 flex-1 truncate", isActiveMailbox ? "text-fg font-medium" : "text-fg-muted")}>{label}</span>
        {badge !== undefined && badge > 0 && (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-[10px] font-bold text-white">
            {badge}
          </span>
        )}
      </button>
      {expanded && (
        <div className="ml-3 flex flex-col gap-0.5 border-l border-border pl-2">
          {FOLDERS.map((f) => {
            const active = isActiveMailbox && activeFolder === f.folder;
            const FolderIcon = f.icon;
            return (
              <Link
                key={f.folder}
                to="/mail/$inboxId/$folder"
                params={{ inboxId: mailbox.id, folder: f.folder }}
                className={cn(
                  "flex h-7 items-center gap-2 rounded-md px-2 text-xs transition-colors",
                  active ? "bg-bg-muted text-fg font-medium" : "text-fg-muted hover:bg-bg-muted/60 hover:text-fg",
                )}
              >
                <FolderIcon className="size-3 shrink-0" />
                {f.label}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
