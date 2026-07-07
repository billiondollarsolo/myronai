import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
export function AgentsAdminView() {
    const queryClient = useQueryClient();
    const [creating, setCreating] = useState(false);
    const { data } = useQuery({
        queryKey: ["agents"],
        queryFn: () => api.get("/v1/agents"),
    });
    const deleteMutation = useMutation({
        mutationFn: (id) => api.delete(`/v1/agents/${id}`),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["agents"] });
            toast.success("Agent deleted");
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
    });
    return (_jsxs("div", { className: "flex flex-1 flex-col overflow-hidden", children: [_jsxs("header", { className: "flex h-12 items-center gap-2 border-b border-border px-4", children: [_jsx(Bot, { className: "size-4" }), _jsx("h1", { className: "text-sm font-semibold", children: "Agents" }), _jsxs(Button, { size: "sm", className: "ml-auto", onClick: () => setCreating(true), children: [_jsx(Plus, { className: "size-3.5" }), "New agent"] })] }), _jsx(ScrollArea, { className: "flex-1", children: _jsxs("div", { className: "mx-auto max-w-3xl space-y-2 p-4", children: [data?.items.map((a) => (_jsx("div", { className: "rounded-lg border border-border bg-bg-subtle p-3", children: _jsxs("div", { className: "flex items-center gap-2", children: [_jsx("div", { className: "flex size-8 items-center justify-center rounded-md bg-bg-muted", children: _jsx(Bot, { className: "size-4 text-accent" }) }), _jsxs("div", { className: "flex-1", children: [_jsx("div", { className: "text-sm font-medium", children: a.name }), a.description && _jsx("div", { className: "text-xs text-fg-subtle", children: a.description })] }), _jsx(Badge, { variant: a.status === "active" ? "success" : a.status === "paused" ? "warning" : "danger", children: a.status }), _jsx(Button, { variant: "ghost", size: "icon-sm", onClick: () => deleteMutation.mutate(a.id), children: _jsx(Trash2, { className: "size-3.5 text-danger" }) })] }) }, a.id))), data?.items.length === 0 && _jsx("p", { className: "py-10 text-center text-sm text-fg-subtle", children: "No agents yet" })] }) }), _jsx(CreateAgentDialog, { open: creating, onClose: () => setCreating(false) })] }));
}
function CreateAgentDialog({ open, onClose }) {
    const queryClient = useQueryClient();
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const create = async () => {
        await api.post("/v1/agents", { name, description });
        toast.success("Agent created");
        queryClient.invalidateQueries({ queryKey: ["agents"] });
        onClose();
        setName("");
        setDescription("");
    };
    return (_jsx(Dialog, { open: open, onOpenChange: (o) => !o && onClose(), children: _jsxs(DialogContent, { children: [_jsx(DialogHeader, { children: _jsx(DialogTitle, { children: "Create agent" }) }), _jsxs("div", { className: "space-y-3", children: [_jsxs("div", { children: [_jsx("label", { className: "label", children: "Name" }), _jsx(Input, { value: name, onChange: (e) => setName(e.target.value), placeholder: "e.g. Support Agent" })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Description" }), _jsx(Textarea, { value: description, onChange: (e) => setDescription(e.target.value), placeholder: "What does this agent do?" })] }), _jsxs("div", { className: "flex justify-end gap-2 pt-2", children: [_jsx(Button, { variant: "ghost", onClick: onClose, children: "Cancel" }), _jsx(Button, { onClick: create, disabled: !name, children: "Create" })] })] })] }) }));
}
