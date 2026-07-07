import { createFileRoute } from "@tanstack/react-router";
import { DmarcReportsView } from "@/components/admin-views";
export const Route = createFileRoute("/admin/dmarc")({ component: DmarcReportsView });
