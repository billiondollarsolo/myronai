import { createFileRoute } from "@tanstack/react-router";
import { AgentsAdminView } from "@/components/admin-agents-view";
export const Route = createFileRoute("/admin/agents")({
    component: AgentsAdminView,
});
