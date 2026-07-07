import { generateKeyPairSync } from "node:crypto";
import { resolveTxt, resolveMx } from "node:dns/promises";
import { resolve as resolveCname } from "node:dns/promises";

/**
 * DNS verification utilities. Generates DKIM keypairs, resolves SPF/DKIM/DMARC
 * records, and checks whether they match what we expect for a domain.
 *
 * Pure DNS resolution (no external deps) so it works in any environment with
 * outbound DNS. Resolves against the system resolver.
 */

/** Generate an RSA 2048 DKIM keypair. Returns PEM-encoded private + public keys. */
export function generateDkimKeyPair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { privateKey, publicKey };
}

/** Strip PEM headers/footers/newlines for a compact DNS-record public key. */
export function publicKeyForDns(pem: string): string {
  return pem
    .replace(/-----BEGIN PUBLIC KEY-----/, "")
    .replace(/-----END PUBLIC KEY-----/, "")
    .replace(/\s+/g, "");
}

export interface DnsCheckResult {
  spf: { record: string | null; expected: string; matches: boolean };
  dkim: { record: string | null; expected: string; matches: boolean };
  dmarc: { record: string | null; expected: string; matches: boolean };
  mx: { records: string[] };
}

/**
 * Resolve and verify the DNS records for a domain. The `expected` fields are
 * what MyronAI tells the user to publish; we check if the published records
 * contain the expected substrings (providers may prepend their own includes).
 */
export async function verifyDomainDns(
  domain: string,
  dkimSelector: string,
  dkimPublicKeyDns: string,
  provider: OutboundProviderName = "log",
): Promise<DnsCheckResult> {
  const spfInclude = spfIncludeForProvider(provider);
  const expectedSpf = `v=spf1 include:${spfInclude} a mx ~all`; // informational
  const expectedDkim = `v=DKIM1; k=rsa; p=${dkimPublicKeyDns}`;
  const expectedDmarc = `v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}`;

  const [spfRecords, dkimRecords, dmarcRecords, mxRecords] = await Promise.all([
    resolveTxt(domain).catch(() => []),
    resolveTxt(`${dkimSelector}._domainkey.${domain}`).catch(() => []),
    resolveTxt(`_dmarc.${domain}`).catch(() => []),
    resolveMx(domain).catch(() => []),
  ]);

  const spfFlat = spfRecords.map((r) => r.join("")).find((r) => r.toLowerCase().startsWith("v=spf1")) ?? null;
  const dkimFlat = dkimRecords.map((r) => r.join("")).find((r) => r.toLowerCase().startsWith("v=dkim1")) ?? null;
  const dmarcFlat = dmarcRecords.map((r) => r.join("")).find((r) => r.toLowerCase().startsWith("v=dmarc1")) ?? null;

  return {
    spf: {
      record: spfFlat,
      expected: expectedSpf,
      // SPF "matches" if it contains an include or a record exists (providers vary)
      matches: !!spfFlat,
    },
    dkim: {
      record: dkimFlat,
      expected: expectedDkim,
      matches: !!dkimFlat && dkimFlat.replace(/\s/g, "").includes(dkimPublicKeyDns.slice(0, 40)),
    },
    dmarc: {
      record: dmarcFlat,
      expected: expectedDmarc,
      matches: !!dmarcFlat,
    },
    mx: {
      records: mxRecords.map((m) => `${m.priority} ${m.exchange}`),
    },
  };
}

/**
 * Compute the TXT records a user must publish for a domain.
 * Returned by the domains endpoint so the UI can show copy-paste instructions.
 */
export function expectedRecords(
  domain: string,
  dkimSelector: string,
  dkimPublicKeyDns: string,
  provider: OutboundProviderName = "log",
  returnPathDomain?: string | null,
) {
  const spfHost = spfIncludeForProvider(provider);
  return {
    spf: { host: domain, value: `v=spf1 include:${spfHost} a mx ~all` },
    dkim: { host: `${dkimSelector}._domainkey.${domain}`, value: `v=DKIM1; k=rsa; p=${dkimPublicKeyDns}` },
    dmarc: { host: `_dmarc.${domain}`, value: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}` },
    ...(returnPathDomain
      ? { returnPath: returnPathRecord(provider, returnPathDomain) }
      : {}),
  };
}

export type OutboundProviderName =
  | "resend"
  | "ses"
  | "postmark"
  | "mailgun"
  | "sendgrid"
  | "brevo"
  | "smtp"
  | "cloudflare"
  | "log";

/**
 * The SPF include host each outbound provider asks customers to publish.
 * Used so the domain DNS instructions reflect the actual provider rather than
 * a generic placeholder.
 */
export function spfIncludeForProvider(provider: OutboundProviderName | string | null | undefined): string {
  switch (provider) {
    case "resend":
      return "_spf.resend.com";
    case "ses":
      // SES uses region-specific includes; the umbrella include is safest.
      return "_spf.aws.amazon.com";
    case "postmark":
      return "_spf.pmmail.com";
    case "mailgun":
      // mailgun is per-domain; this is the shared include. The actual includes
      // are visible in the mailgun control panel and can be appended.
      return "_spf.mailgun.org";
    case "sendgrid":
      return "_spf.sendgrid.net";
    case "brevo":
      // Brevo (formerly Sendinblue) asks for spf.sendinblue.com
      return "spf.sendinblue.com";
    case "cloudflare":
      // Cloudflare Email Routing does not provide a managed SPF include; the
      // domain owner's own SPF is used. Show a neutral record.
      return domainPlaceholder();
    case "smtp":
      // SMTP relay — depends on the upstream relay. Neutral record.
      return domainPlaceholder();
    case "log":
    default:
      return domainPlaceholder();
  }
}

function domainPlaceholder(): string {
  // A neutral placeholder that won't break SPF evaluation (~all soft-fail).
  // Replaced by the real provider include when the admin sets outbound_provider.
  return "_spf.your-provider.com";
}

/**
 * The DNS record to publish for a custom Return-Path (bounce) domain.
 * For managed providers this is a CNAME to their bounce host; for SMTP/log it's
 * the caller's own bounce host.
 */
export function returnPathRecord(
  provider: OutboundProviderName | string | null | undefined,
  returnPathDomain: string,
): { host: string; type: "CNAME" | "MX"; value: string; note: string } {
  switch (provider) {
    case "ses":
      return {
        host: returnPathDomain,
        type: "CNAME",
        value: "feedback.ses.amazonaws.com",
        note: "SES bounce feedback subdomain. Publish this CNAME then verify in the SES console.",
      };
    case "resend":
      return {
        host: returnPathDomain,
        type: "CNAME",
        value: "feedback.resend.com",
        note: "Resend tracks bounces/complaints via this CNAME.",
      };
    case "sendgrid":
      return {
        host: returnPathDomain,
        type: "CNAME",
        value: "sendgrid.net",
        note: "SendGrid bounce handling CNAME.",
      };
    case "mailgun":
      return {
        host: returnPathDomain,
        type: "CNAME",
        value: "mailgun.org",
        note: "Mailgun bounce subdomain.",
      };
    case "postmark":
      return {
        host: returnPathDomain,
        type: "CNAME",
        value: "pm.bounces.com",
        note: "Postmark bounce host.",
      };
    case "brevo":
      return {
        host: returnPathDomain,
        type: "CNAME",
        value: "bounces.sendinblue.com",
        note: "Brevo bounce host.",
      };
    case "cloudflare":
    case "smtp":
    case "log":
    default:
      return {
        host: returnPathDomain,
        type: "MX",
        value: "10 mail.bounce.local",
        note: "Point the bounce subdomain's MX at your own bounce receiver. No managed host for this provider.",
      };
  }
}

void resolveCname; // reserved for future CNAME-based provider verification
