import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from "react";
import { toast } from "sonner";
import QRCode from "qrcode";
import { ShieldCheck, Loader2 } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
/**
 * MFA enrollment widget. Uses better-auth's two-factor plugin client API:
 *   - enable(password) → returns backup codes
 *   - getTotpURI() → returns the otpauth:// URI for QR
 *   - verifyTotp(code) → confirms enrollment
 *   - disable({ password }) → removes TOTP
 */
export function MfaSection({ enabled }) {
    const [enrolling, setEnrolling] = useState(false);
    const [qrUrl, setQrUrl] = useState(null);
    const [backupCodes, setBackupCodes] = useState(null);
    const [code, setCode] = useState("");
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [mfaOn, setMfaOn] = useState(enabled);
    const [svgDataUrl, setSvgDataUrl] = useState(null);
    const startEnroll = async () => {
        setBusy(true);
        try {
            const res = await authClient.twoFactor.enable({ password });
            if (res.error)
                throw new Error(res.error.message);
            setBackupCodes(res.data?.backupCodes ?? null);
            // Fetch the TOTP URI for the QR code
            const uriRes = await authClient.twoFactor.getTotpUri({});
            if (uriRes.data) {
                setQrUrl(uriRes.data.totpURI);
                const svg = await QRCode.toString(uriRes.data.totpURI, { type: "svg" });
                setSvgDataUrl(`data:image/svg+xml;base64,${btoa(svg)}`);
            }
            setEnrolling(true);
        }
        catch (err) {
            toast.error(err instanceof Error ? err.message : "Failed to start MFA enrollment");
        }
        finally {
            setBusy(false);
        }
    };
    const verifyEnroll = async () => {
        setBusy(true);
        try {
            const res = await authClient.twoFactor.verifyTotp({ code });
            if (res.error)
                throw new Error(res.error.message);
            toast.success("Two-factor enabled");
            setMfaOn(true);
            setEnrolling(false);
            setQrUrl(null);
            setSvgDataUrl(null);
            setCode("");
        }
        catch (err) {
            toast.error(err instanceof Error ? err.message : "Invalid code");
        }
        finally {
            setBusy(false);
        }
    };
    const disable = async () => {
        setBusy(true);
        try {
            const res = await authClient.twoFactor.disable({ password });
            if (res.error)
                throw new Error(res.error.message);
            toast.success("Two-factor disabled");
            setMfaOn(false);
            setPassword("");
        }
        catch (err) {
            toast.error(err instanceof Error ? err.message : "Failed to disable");
        }
        finally {
            setBusy(false);
        }
    };
    return (_jsxs(Card, { children: [_jsx(CardHeader, { children: _jsxs("div", { className: "flex items-center gap-2", children: [_jsx(ShieldCheck, { className: "size-4 text-accent" }), _jsx(CardTitle, { children: "Two-factor authentication" }), mfaOn && _jsx(Badge, { variant: "success", children: "Enabled" })] }) }), _jsxs(CardContent, { children: [!mfaOn && !enrolling && (_jsxs("div", { className: "space-y-3", children: [_jsx("p", { className: "text-sm text-fg-muted", children: "Protect your account with a TOTP authenticator app." }), _jsxs("div", { className: "flex gap-2", children: [_jsx(Input, { type: "password", placeholder: "Your password", value: password, onChange: (e) => setPassword(e.target.value) }), _jsxs(Button, { onClick: startEnroll, disabled: busy || !password, children: [busy ? _jsx(Loader2, { className: "size-3.5 animate-spin" }) : null, "Enable"] })] })] })), enrolling && qrUrl && (_jsxs("div", { className: "space-y-3", children: [_jsx("p", { className: "text-sm text-fg-muted", children: "Scan with Google Authenticator, 1Password, or Authy, then enter the 6-digit code." }), svgDataUrl && (_jsx("div", { className: "flex justify-center rounded-md bg-white p-3", children: _jsx("img", { src: svgDataUrl, alt: "TOTP QR code", width: 160, height: 160 }) })), backupCodes && backupCodes.length > 0 && (_jsxs("div", { children: [_jsx("label", { className: "label", children: "Backup codes (store securely)" }), _jsx("code", { className: "block rounded-md border border-border bg-bg p-2 font-mono text-xs text-fg-muted", children: backupCodes.join(" · ") })] })), _jsxs("div", { className: "flex gap-2", children: [_jsx(Input, { placeholder: "123456", value: code, onChange: (e) => setCode(e.target.value), maxLength: 6, className: "font-mono" }), _jsx(Button, { onClick: verifyEnroll, disabled: busy || code.length < 6, children: "Verify" })] })] })), mfaOn && (_jsxs("div", { className: "space-y-3", children: [_jsx("p", { className: "text-sm text-fg-muted", children: "Enter your password to disable two-factor." }), _jsxs("div", { className: "flex gap-2", children: [_jsx(Input, { type: "password", placeholder: "Your password", value: password, onChange: (e) => setPassword(e.target.value) }), _jsx(Button, { variant: "danger", onClick: disable, disabled: busy || !password, children: "Disable" })] })] }))] })] }));
}
