import { createFileRoute } from "@tanstack/react-router";
import { SuppressionsView } from "@/components/admin-views";
export const Route = createFileRoute("/admin/suppressions")({ component: SuppressionsView });
