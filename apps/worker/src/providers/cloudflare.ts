import type { IOutboundProvider, OutboundMessage, SendResult } from "./types.js";
import { ProviderError } from "./types.js";

/**
 * Cloudflare Email Service adapter.
 *
 * IMPORTANT ARCHITECTURE NOTE — read before deploying:
 * Cloudflare Email Service sends mail from *inside* a Worker via a binding
 * (`env.SEND_EMAIL.send(...)`), not from an external process over HTTP like
 * Resend/Mailgun. You cannot call it directly from this Node worker.
 *
 * The supported integration pattern is a thin "send proxy" Worker that you
 * deploy to Cloudflare:
 *
 *   // worker.js (deploy separately)
 *   export default {
 *     async fetch(req, env) {
 *       const auth = req.headers.get("x-proxy-token");
 *       if (auth !== env.PROXY_TOKEN) return new Response("forbidden", { status: 403 });
 *       const msg = await req.json();
 *       const messageId = await env.SEND_EMAIL.send({
 *         from: msg.from, to: msg.to, cc: msg.cc, bcc: msg.bcc,
 *         subject: msg.subject, text: msg.text, html: msg.html,
 *         headers: msg.headers,
 *       });
 *       return Response.json({ messageId });
 *     }
 *   }
 *
 * This adapter calls that proxy's HTTP endpoint. Configure:
 *   CLOUDFLARE_EMAIL_PROXY_URL   https://your-send-worker.workers.dev
 *   CLOUDFLARE_EMAIL_PROXY_TOKEN the PROXY_TOKEN you set on the Worker
 *
 * Inbound via Cloudflare Email Routing is already handled by apps/smtp-inbound
 * (point an MX or Cloudflare route at it), so this provider is outbound-only.
 */
export class CloudflareEmailProvider implements IOutboundProvider {
  readonly name = "cloudflare";
  private proxyUrl: string;
  private proxyToken: string;

  constructor(opts: { proxyUrl: string; proxyToken: string }) {
    if (!opts.proxyUrl) throw new ProviderError("CLOUDFLARE_EMAIL_PROXY_URL is not set");
    if (!opts.proxyToken) throw new ProviderError("CLOUDFLARE_EMAIL_PROXY_TOKEN is not set");
    this.proxyUrl = opts.proxyUrl;
    this.proxyToken = opts.proxyToken;
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const body = {
      from: msg.from,
      to: msg.to,
      cc: msg.cc,
      bcc: msg.bcc,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      headers: msg.headers,
      // Attachments: base64-encode (the proxy Worker can re-attach them).
      attachments: msg.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content.toString("base64"),
        contentType: a.contentType,
      })),
    };

    const res = await fetch(this.proxyUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-proxy-token": this.proxyToken,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new ProviderError(`Cloudflare Email proxy error ${res.status}: ${text}`, {
        status: res.status,
        body: text,
      });
    }
    const json = (await res.json()) as { messageId?: string; id?: string };
    return {
      providerMessageId: json.messageId ?? json.id ?? `cf_${Date.now()}`,
      raw: json,
    };
  }
}
