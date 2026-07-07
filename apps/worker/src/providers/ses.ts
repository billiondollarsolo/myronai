import { createHmac, createHash } from "node:crypto";
import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { ProviderError } from "./types.js";
import { buildRawMime } from "./composer.js";

/**
 * AWS SES adapter.
 *
 * Credentials: explicit SES_ACCESS_KEY_ID + SES_SECRET_ACCESS_KEY, or — when
 * those are absent — the ambient AWS SDK credential chain (IAM role, env, etc.)
 * via dynamic import of @aws-sdk/client-ses. Region from SES_REGION.
 *
 * SES signs DKIM for verified identities (Easy DKIM), so the per-domain dkim
 * key on the message is usually not needed; it's still applied to the raw MIME
 * by buildRawMime if present.
 *
 * We use the SendRawEmail HTTP action with SigV4 so the worker doesn't hard-
 * depend on @aws-sdk. If you're already using the SDK elsewhere, swap send().
 */
export class SesProvider implements IOutboundProvider {
  readonly name = "ses";
  private accessKeyId?: string;
  private secretAccessKey?: string;
  private region: string;

  constructor(opts: { accessKeyId?: string; secretAccessKey?: string; region: string }) {
    this.accessKeyId = opts.accessKeyId;
    this.secretAccessKey = opts.secretAccessKey;
    this.region = opts.region || "us-east-1";
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const rawMime = await buildRawMime(msg);
    // envelopeFrom (SRS-rewritten) is the MAIL FROM / SES Source; fall back to From header.
    const source = msg.envelopeFrom ?? msg.from;

    if (!this.accessKeyId || !this.secretAccessKey) {
      // Ambient credentials via the AWS SDK (optional dependency).
      return sendViaSdk(this.region, rawMime, source);
    }

    const messageId = await sendViaHttp({
      region: this.region,
      rawMime,
      from: source,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
    });
    return { providerMessageId: messageId, raw: { provider: "ses", region: this.region } };
  }
}

async function sendViaSdk(region: string, rawMime: string, from: string): Promise<SendResult> {
  try {
    const { SESClient, SendRawEmailCommand } = await import("@aws-sdk/client-ses");
    const client = new SESClient({ region });
    const res = await client.send(
      new SendRawEmailCommand({ RawMessage: { Data: Buffer.from(rawMime) }, Source: from }),
    );
    return { providerMessageId: res.MessageId ?? `ses_${Date.now()}`, raw: { provider: "ses", region, via: "sdk" } };
  } catch (err) {
    throw new ProviderError("SES send failed (SDK path); is @aws-sdk/client-ses installed?", err);
  }
}

async function sendViaHttp(opts: {
  region: string;
  rawMime: string;
  from: string;
  accessKeyId: string;
  secretAccessKey: string;
}): Promise<string> {
  const host = `email.${opts.region}.amazonaws.com`;
  const body = new URLSearchParams({
    Action: "SendRawEmail",
    "RawMessage.Data": Buffer.from(opts.rawMime).toString("base64"),
    Source: opts.from,
  }).toString();

  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const canonicalHeaders = `host:${host}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-date";
  const canonicalRequest = ["POST", "/", "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const credentialScope = `${dateStamp}/${opts.region}/ses/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256(canonicalRequest)].join("\n");

  const signingKey = [dateStamp, opts.region, "ses", "aws4_request"].reduce<Buffer>(
    (key, data) => hmac(key, data),
    hmac("AWS4" + opts.secretAccessKey, dateStamp),
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(`https://${host}/`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      host,
      "x-amz-date": amzDate,
      authorization,
    },
    body,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new ProviderError(`SES API error ${res.status}: ${text}`, { status: res.status, body: text });
  }
  const xml = await res.text();
  const match = xml.match(/<MessageId>([^<]+)<\/MessageId>/);
  return match?.[1] ?? `ses_${Date.now()}`;
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}
