import { createRootRouteWithContext, Outlet, useRouterState, useRouter } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { AppShell } from "@/components/app-shell";
import { AdminShell } from "@/components/admin-shell";

interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootComponent,
});

function RootComponent() {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data: session, isPending } = authClient.useSession();
  const [bootstrapped, setBootstrapped] = useState(false);

  useEffect(() => {
    if (!isPending) setBootstrapped(true);
  }, [isPending]);

  const isPublic = pathname === "/login" || pathname.startsWith("/api/");
  const isAdminRoute = pathname.startsWith("/admin");
  const role = (session?.user as { role?: string } | undefined)?.role ?? "member";
  const isAdmin = role === "owner" || role === "admin";

  useEffect(() => {
    if (!bootstrapped) return;
    if (!session?.user && !isPublic) {
      router.navigate({ to: "/login", replace: true });
    }
    if (session?.user && pathname === "/login") {
      router.navigate({ to: "/mail", replace: true });
    }
    if (session?.user && isAdminRoute && !isAdmin) {
      router.navigate({ to: "/mail", replace: true });
    }
  }, [bootstrapped, session, isPublic, isAdminRoute, isAdmin, pathname, router]);

  if (!bootstrapped) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg text-fg-subtle">
        <span className="text-sm">Loading…</span>
      </div>
    );
  }

  if (isPublic) return <Outlet />;

  if (!session?.user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg text-fg-subtle">
        <span className="text-sm">Redirecting…</span>
      </div>
    );
  }

  // Admin routes get the AdminShell; everything else gets the Mail AppShell
  if (isAdminRoute && isAdmin) return <AdminShell />;
  return <AppShell />;
}
