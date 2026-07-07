import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeft,
  Ban,
  Bot,
  FileBarChart,
  Globe,
  KeyRound,
  Mail,
  Receipt,
  ScrollText,
  Settings,
  Shield,
  Users,
  Webhook,
} from "lucide-react";
import { cn } from "@/lib/utils";

type AdminNavItem = { to: string; label: string; icon: typeof Settings; exact?: boolean };

const adminNav: AdminNavItem[] = [
  { to: "/admin", label: "Dashboard", icon: Settings, exact: true },
  { to: "/admin/users", label: "Users", icon: Users },
  { to: "/admin/agents", label: "Agents", icon: Bot },
  { to: "/admin/groups", label: "Groups", icon: Users },
  { to: "/admin/domains", label: "Domains", icon: Globe },
  { to: "/admin/dmarc", label: "DMARC Reports", icon: FileBarChart },
  { to: "/admin/keys", label: "API Keys", icon: KeyRound },
  { to: "/admin/webhooks", label: "Webhooks", icon: Webhook },
  { to: "/admin/policies", label: "Policies", icon: Shield },
  { to: "/admin/suppressions", label: "Suppressions", icon: Ban },
  { to: "/admin/billing", label: "Billing", icon: Receipt },
  { to: "/admin/settings", label: "Org Settings", icon: Settings },
  { to: "/admin/audit", label: "Audit Log", icon: ScrollText },
];

/** Admin layout — separate from the mail sidebar. Has a "Back to Mail" button. */
export function AdminShell() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  return (
    <div className="flex h-screen overflow-hidden bg-bg text-fg">
      <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-bg-subtle">
        <div className="flex h-12 items-center gap-2 px-3">
          <div className="flex size-6 items-center justify-center rounded-md bg-accent text-accent-fg">
            <Shield className="size-3.5" />
          </div>
          <span className="text-sm font-semibold tracking-tight">Admin</span>
        </div>

        <div className="px-2 pb-2">
          <Link
            to="/mail"
            className="flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-bg-muted/60 hover:text-fg"
          >
            <ArrowLeft className="size-4" />
            Back to Mail
          </Link>
        </div>

        <nav className="flex flex-1 flex-col gap-0.5 px-2">
          {adminNav.map((item) => {
            const active = item.exact ? pathname === item.to : pathname.startsWith(item.to);
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={cn(
                  "flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors",
                  active ? "bg-bg-muted text-fg" : "text-fg-muted hover:bg-bg-muted/60 hover:text-fg",
                )}
              >
                <Icon className="size-4" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      </aside>

      <div className="flex flex-1 flex-col overflow-hidden">
        <Outlet />
      </div>
    </div>
  );
}
