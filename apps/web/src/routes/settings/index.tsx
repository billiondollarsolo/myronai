import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MfaSection } from "@/components/mfa-section";
import { ShieldCheck } from "lucide-react";

export const Route = createFileRoute("/settings/")({
  component: SettingsView,
});

function SettingsView() {
  const { data: session } = authClient.useSession();
  const navigate = useNavigate();

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <ShieldCheck className="size-4" />
        <h1 className="text-sm font-semibold">Settings</h1>
      </header>
      <ScrollArea className="flex-1">
        <div className="mx-auto max-w-3xl space-y-4 p-4">
          <Card>
            <CardHeader><CardTitle>Account</CardTitle></CardHeader>
            <CardContent>
              <div className="flex items-center justify-between">
                <div className="flex flex-col">
                  <span className="text-sm font-medium">{session?.user?.name ?? session?.user?.email}</span>
                  {session?.user?.email && <span className="text-xs text-fg-subtle">{session.user.email}</span>}
                </div>
                <Button variant="secondary" size="sm" onClick={async () => { await authClient.signOut(); navigate({ to: "/login" }); }}>
                  Sign out
                </Button>
              </div>
            </CardContent>
          </Card>
          <MfaSection enabled={false} />
        </div>
      </ScrollArea>
    </div>
  );
}
