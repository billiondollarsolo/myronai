import * as AvatarPrimitive from "@radix-ui/react-avatar";
import * as React from "react";
import { cn, initials } from "@/lib/utils";

export const Avatar = AvatarPrimitive.Root;
export const AvatarImage = AvatarPrimitive.Image;
export const AvatarFallback = React.forwardRef<
  React.ElementRef<typeof AvatarPrimitive.Fallback>,
  React.ComponentPropsWithoutRef<typeof AvatarPrimitive.Fallback> & { name?: string | null }
>(({ className, name, ...props }, ref) => (
  <AvatarPrimitive.Fallback
    ref={ref}
    className={cn(
      "flex size-full items-center justify-center rounded-md bg-bg-muted text-xs font-medium text-fg-muted",
      className,
    )}
    {...props}
  >
    {initials(name)}
  </AvatarPrimitive.Fallback>
));
AvatarFallback.displayName = "AvatarFallback";
