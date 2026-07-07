import { createFileRoute } from "@tanstack/react-router";
import { BillingView } from "@/components/admin-views";
export const Route = createFileRoute("/admin/billing")({ component: BillingView });
