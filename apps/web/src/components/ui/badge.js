import { jsx as _jsx } from "react/jsx-runtime";
import { cva } from "class-variance-authority";
import { cn } from "@/lib/utils";
const badgeVariants = cva("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium transition-colors", {
    variants: {
        variant: {
            default: "border-border bg-bg-muted text-fg-muted",
            accent: "border-accent/30 bg-accent/10 text-accent",
            success: "border-success/30 bg-success/10 text-success",
            warning: "border-warning/30 bg-warning/10 text-warning",
            danger: "border-danger/30 bg-danger/10 text-danger",
            outline: "border-border text-fg-muted",
        },
    },
    defaultVariants: { variant: "default" },
});
export function Badge({ className, variant, ...props }) {
    return _jsx("span", { className: cn(badgeVariants({ variant }), className), ...props });
}
