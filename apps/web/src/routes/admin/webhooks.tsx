import { createFileRoute } from "@tanstack/react-router";
import { WebhooksView } from "@/components/admin-views";
export const Route = createFileRoute("/admin/webhooks")({ component: WebhooksView });
