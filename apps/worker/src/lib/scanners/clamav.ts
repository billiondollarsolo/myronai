import net from "node:net";
import { parseClamavReply, type ScanResult } from "@myronai/core";
import type { Scanner, ScanContext } from "./types.js";

/**
 * ClamAV virus scanner via clamd's INSTREAM command over TCP. A signature hit
 * yields `{ verdict: "virus", action: "reject" }` — the ingest worker drops
 * such mail without storing it. Fail-open: connection/timeout errors return a
 * clean result so a clamd outage never blocks mail.
 */
export class ClamavScanner implements Scanner {
  readonly name = "clamav";
  /** Virus scanner: a silent outage must not fail-open when fail-closed is set. */
  readonly rejectClass = true;
  constructor(private readonly host: string, private readonly port: number) {}

  async scan(ctx: ScanContext): Promise<ScanResult> {
    const reply = await this.instream(ctx.raw);
    return parseClamavReply(reply, this.name);
  }

  /** Send the raw message to clamd via INSTREAM; resolve its reply string. */
  private instream(raw: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      socket.setTimeout(10_000);
      socket.on("timeout", () => socket.destroy(new Error("clamd timeout")));
      socket.on("error", reject);
      socket.on("data", (d) => chunks.push(d));
      socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      socket.on("connect", () => {
        socket.write("zINSTREAM\0");
        // Frame the payload as <4-byte BE length><data> chunks, then a
        // zero-length chunk to signal end-of-stream.
        const CHUNK = 64 * 1024;
        for (let i = 0; i < raw.length; i += CHUNK) {
          const slice = raw.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(slice.length, 0);
          socket.write(len);
          socket.write(slice);
        }
        socket.write(Buffer.alloc(4)); // 0-length terminator
      });
    });
  }
}
