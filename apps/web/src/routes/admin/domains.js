import { createFileRoute } from "@tanstack/react-router";
import { DomainsAdminView } from "@/components/admin-domains-view";
export const Route = createFileRoute("/admin/domains")({
    component: DomainsAdminView,
});
