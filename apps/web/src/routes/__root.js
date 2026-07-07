import { jsx as _jsx } from "react/jsx-runtime";
import { createRootRouteWithContext, Outlet, useRouterState, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { AppShell } from "@/components/app-shell";
import { AdminShell } from "@/components/admin-shell";
export const Route = createRootRouteWithContext()({
    component: RootComponent,
});
function RootComponent() {
    const router = useRouter();
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    const { data: session, isPending } = authClient.useSession();
    const [bootstrapped, setBootstrapped] = useState(false);
    useEffect(() => {
        if (!isPending)
            setBootstrapped(true);
    }, [isPending]);
    const isPublic = pathname === "/login" || pathname.startsWith("/api/");
    const isAdminRoute = pathname.startsWith("/admin");
    const role = session?.user?.role ?? "member";
    const isAdmin = role === "owner" || role === "admin";
    useEffect(() => {
        if (!bootstrapped)
            return;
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
        return (_jsx("div", { className: "flex min-h-screen items-center justify-center bg-bg text-fg-subtle", children: _jsx("span", { className: "text-sm", children: "Loading\u2026" }) }));
    }
    if (isPublic)
        return _jsx(Outlet, {});
    if (!session?.user) {
        return (_jsx("div", { className: "flex min-h-screen items-center justify-center bg-bg text-fg-subtle", children: _jsx("span", { className: "text-sm", children: "Redirecting\u2026" }) }));
    }
    // Admin routes get the AdminShell; everything else gets the Mail AppShell
    if (isAdminRoute && isAdmin)
        return _jsx(AdminShell, {});
    return _jsx(AppShell, {});
}
