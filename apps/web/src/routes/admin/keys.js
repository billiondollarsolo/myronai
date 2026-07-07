import { createFileRoute } from "@tanstack/react-router";
import { KeysView } from "@/components/admin-views";
export const Route = createFileRoute("/admin/keys")({ component: KeysView });
