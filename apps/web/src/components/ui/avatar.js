import { jsx as _jsx } from "react/jsx-runtime";
import * as AvatarPrimitive from "@radix-ui/react-avatar";
import * as React from "react";
import { cn, initials } from "@/lib/utils";
export const Avatar = AvatarPrimitive.Root;
export const AvatarImage = AvatarPrimitive.Image;
export const AvatarFallback = React.forwardRef(({ className, name, ...props }, ref) => (_jsx(AvatarPrimitive.Fallback, { ref: ref, className: cn("flex size-full items-center justify-center rounded-md bg-bg-muted text-xs font-medium text-fg-muted", className), ...props, children: initials(name) })));
AvatarFallback.displayName = "AvatarFallback";
