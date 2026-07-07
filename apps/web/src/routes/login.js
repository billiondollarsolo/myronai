import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/logo";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
export const Route = createFileRoute("/login")({
    component: LoginPage,
});
function LoginPage() {
    const navigate = useNavigate();
    const [mode, setMode] = useState("signin");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [name, setName] = useState("");
    const [loading, setLoading] = useState(false);
    const submit = async (e) => {
        e.preventDefault();
        setLoading(true);
        try {
            if (mode === "signin") {
                const res = await authClient.signIn.email({ email, password });
                if (res.error)
                    throw new Error(res.error.message);
                toast.success("Signed in");
            }
            else {
                const res = await authClient.signUp.email({ email, password, name });
                if (res.error)
                    throw new Error(res.error.message);
                toast.success("Account created");
            }
            navigate({ to: "/mail" });
        }
        catch (err) {
            toast.error(err instanceof Error ? err.message : "Authentication failed");
        }
        finally {
            setLoading(false);
        }
    };
    return (_jsx("div", { className: "flex min-h-screen items-center justify-center bg-bg p-4", children: _jsxs("div", { className: "w-full max-w-sm space-y-6", children: [_jsxs("div", { className: "flex flex-col items-center gap-2", children: [_jsx(Logo, { className: "size-10 rounded-lg" }), _jsx("h1", { className: "text-xl font-semibold tracking-tight", children: "MyronAI" }), _jsx("p", { className: "text-sm text-fg-muted", children: mode === "signin" ? "Sign in to your mailbox" : "Create your account" })] }), _jsxs("form", { onSubmit: submit, className: "space-y-3", children: [mode === "signup" && (_jsxs("div", { children: [_jsx("label", { className: "label", children: "Name" }), _jsx(Input, { value: name, onChange: (e) => setName(e.target.value), required: true })] })), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Email" }), _jsx(Input, { type: "email", value: email, onChange: (e) => setEmail(e.target.value), required: true })] }), _jsxs("div", { children: [_jsx("label", { className: "label", children: "Password" }), _jsx(Input, { type: "password", value: password, onChange: (e) => setPassword(e.target.value), required: true })] }), _jsx(Button, { type: "submit", className: "w-full", disabled: loading, children: loading ? "…" : mode === "signin" ? "Sign in" : "Create account" })] }), _jsxs("div", { className: "flex items-center gap-3", children: [_jsx("div", { className: "h-px flex-1 bg-border" }), _jsx("span", { className: "text-xs text-fg-subtle", children: "or" }), _jsx("div", { className: "h-px flex-1 bg-border" })] }), _jsxs("div", { className: "space-y-2", children: [_jsx(Button, { variant: "secondary", className: "w-full", onClick: () => authClient.signIn.social({ provider: "google", callbackURL: "/mail" }), children: "Continue with Google" }), _jsx(Button, { variant: "secondary", className: "w-full", onClick: () => authClient.signIn.social({ provider: "github", callbackURL: "/mail" }), children: "Continue with GitHub" })] }), _jsxs("p", { className: "text-center text-xs text-fg-subtle", children: [mode === "signin" ? "Need an account? " : "Already have one? ", _jsx("button", { type: "button", className: "text-accent hover:underline", onClick: () => setMode(mode === "signin" ? "signup" : "signin"), children: mode === "signin" ? "Sign up" : "Sign in" })] })] }) }));
}
