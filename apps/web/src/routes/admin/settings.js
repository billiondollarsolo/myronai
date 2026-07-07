import { createFileRoute } from "@tanstack/react-router";
import { OrgSettingsView } from "@/components/admin-views";
export const Route = createFileRoute("/admin/settings")({ component: OrgSettingsView });
