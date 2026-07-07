import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Bot, CheckCircle2, Globe, Inbox, KeyRound, Users } from "lucide-react";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";

export const Route = createFileRoute("/admin/")({
  component: AdminDashboard,
});

function AdminDashboard() {
  const { data: stats } = useQuery({
    queryKey: ["admin-stats"],
    queryFn: () => api.get<{
      inboxes: number;
      agents: number;
      messages: number;
      pending_approvals: number;
      pending_drafts: number;
    }>("/v1/admin/stats"),
  });

  const cards = [
    { label: "Inboxes", value: stats?.inboxes ?? "—", icon: Inbox, to: "/admin/domains" },
    { label: "Agents", value: stats?.agents ?? "—", icon: Bot, to: "/admin/agents" },
    { label: "Messages", value: stats?.messages ?? "—", icon: Inbox, to: "/admin/audit" },
    { label: "Pending Approvals", value: stats?.pending_approvals ?? "—", icon: CheckCircle2, to: "/approvals" },
  ];

  const links = [
    { to: "/admin/users", label: "Manage Users", icon: Users },
    { to: "/admin/agents", label: "Manage Agents", icon: Bot },
    { to: "/admin/domains", label: "Domains & DNS", icon: Globe },
    { to: "/admin/keys", label: "API Keys", icon: KeyRound },
  ];

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <h1 className="text-sm font-semibold">Admin Dashboard</h1>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl space-y-4 p-4">
          {/* Stats grid */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {cards.map((card) => (
              <Card key={card.label}>
                <CardContent className="p-3">
                  <div className="flex items-center gap-2">
                    <card.icon className="size-4 text-fg-subtle" />
                    <span className="text-2xl font-bold">{card.value}</span>
                  </div>
                  <div className="mt-1 text-xs text-fg-muted">{card.label}</div>
                </CardContent>
              </Card>
            ))}
          </div>

          {/* Quick links */}
          <Card>
            <CardHeader><CardTitle>Quick Actions</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-2 gap-2">
              {links.map((link) => (
                <Link
                  key={link.to}
                  to={link.to}
                  className="flex items-center gap-2 rounded-md border border-border bg-bg p-3 text-sm transition-colors hover:bg-bg-muted"
                >
                  <link.icon className="size-4 text-accent" />
                  {link.label}
                </Link>
              ))}
            </CardContent>
          </Card>
        </div>
      </ScrollArea>
    </div>
  );
}
