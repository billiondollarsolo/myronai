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
export function MfaSection({ enabled }: { enabled: boolean }) {
  const [enrolling, setEnrolling] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [mfaOn, setMfaOn] = useState(enabled);
  const [svgDataUrl, setSvgDataUrl] = useState<string | null>(null);

  const startEnroll = async () => {
    setBusy(true);
    try {
      const res = await authClient.twoFactor.enable({ password });
      if (res.error) throw new Error(res.error.message);
      setBackupCodes(res.data?.backupCodes ?? null);
      // Fetch the TOTP URI for the QR code
      const uriRes = await authClient.twoFactor.getTotpUri({});
      if (uriRes.data) {
        setQrUrl(uriRes.data.totpURI);
        const svg = await QRCode.toString(uriRes.data.totpURI, { type: "svg" });
        setSvgDataUrl(`data:image/svg+xml;base64,${btoa(svg)}`);
      }
      setEnrolling(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start MFA enrollment");
    } finally {
      setBusy(false);
    }
  };

  const verifyEnroll = async () => {
    setBusy(true);
    try {
      const res = await authClient.twoFactor.verifyTotp({ code });
      if (res.error) throw new Error(res.error.message);
      toast.success("Two-factor enabled");
      setMfaOn(true);
      setEnrolling(false);
      setQrUrl(null);
      setSvgDataUrl(null);
      setCode("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Invalid code");
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      const res = await authClient.twoFactor.disable({ password });
      if (res.error) throw new Error(res.error.message);
      toast.success("Two-factor disabled");
      setMfaOn(false);
      setPassword("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to disable");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-accent" />
          <CardTitle>Two-factor authentication</CardTitle>
          {mfaOn && <Badge variant="success">Enabled</Badge>}
        </div>
      </CardHeader>
      <CardContent>
        {!mfaOn && !enrolling && (
          <div className="space-y-3">
            <p className="text-sm text-fg-muted">Protect your account with a TOTP authenticator app.</p>
            <div className="flex gap-2">
              <Input type="password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} />
              <Button onClick={startEnroll} disabled={busy || !password}>
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                Enable
              </Button>
            </div>
          </div>
        )}

        {enrolling && qrUrl && (
          <div className="space-y-3">
            <p className="text-sm text-fg-muted">
              Scan with Google Authenticator, 1Password, or Authy, then enter the 6-digit code.
            </p>
            {svgDataUrl && (
              <div className="flex justify-center rounded-md bg-white p-3">
                <img src={svgDataUrl} alt="TOTP QR code" width={160} height={160} />
              </div>
            )}
            {backupCodes && backupCodes.length > 0 && (
              <div>
                <label className="label">Backup codes (store securely)</label>
                <code className="block rounded-md border border-border bg-bg p-2 font-mono text-xs text-fg-muted">
                  {backupCodes.join(" · ")}
                </code>
              </div>
            )}
            <div className="flex gap-2">
              <Input placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} maxLength={6} className="font-mono" />
              <Button onClick={verifyEnroll} disabled={busy || code.length < 6}>
                Verify
              </Button>
            </div>
          </div>
        )}

        {mfaOn && (
          <div className="space-y-3">
            <p className="text-sm text-fg-muted">Enter your password to disable two-factor.</p>
            <div className="flex gap-2">
              <Input type="password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} />
              <Button variant="danger" onClick={disable} disabled={busy || !password}>
                Disable
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
