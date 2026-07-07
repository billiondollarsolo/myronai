import { createFileRoute } from "@tanstack/react-router";
import { PoliciesView } from "@/components/admin-views";
export const Route = createFileRoute("/admin/policies")({ component: PoliciesView });
