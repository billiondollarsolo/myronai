import { createFileRoute } from "@tanstack/react-router";
import { AuditView } from "@/components/admin-views";
export const Route = createFileRoute("/admin/audit")({ component: AuditView });
