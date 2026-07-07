import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { env } from "@myronai/config";

export interface ObjectStore {
  put(key: string, data: Buffer | Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

let _store: ObjectStore | null = null;

/**
 * Returns a singleton object store. Uses S3-compatible storage (RustFS by
 * default — Rust-based, Apache-2.0, drop-in MinIO replacement) when credentials
 * are present, otherwise falls back to the local filesystem so dev works with
 * zero cloud config. Works with any S3-API server: RustFS, MinIO, AWS S3,
 * Cloudflare R2, Backblaze B2.
 */
export function getStore(): ObjectStore {
  if (_store) return _store;
  const e = env();
  if (e.S3_ACCESS_KEY && e.S3_SECRET_KEY) {
    _store = new S3Store();
  } else {
    _store = new LocalStore();
  }
  return _store;
}

class S3Store implements ObjectStore {
  private client: S3Client;
  private bucket: string;
  private _ensured: Promise<void> | null = null;

  constructor() {
    const e = env();
    this.bucket = e.S3_BUCKET;
    this.client = new S3Client({
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      forcePathStyle: e.S3_FORCE_PATH_STYLE,
      credentials:
        e.S3_ACCESS_KEY && e.S3_SECRET_KEY
          ? { accessKeyId: e.S3_ACCESS_KEY, secretAccessKey: e.S3_SECRET_KEY }
          : undefined,
    });
  }

  /**
   * Ensure the bucket exists (RustFS, unlike MinIO, does not auto-create on
   * first write). Idempotent — runs once per process on first operation.
   */
  private ensureBucket(): Promise<void> {
    if (!this._ensured) {
      this._ensured = this.client
        .send(new CreateBucketCommand({ Bucket: this.bucket }))
        .then(() => {})
        .catch((err: unknown) => {
          // BucketAlreadyOwnedByYou / BucketAlreadyExists → fine, already created
          const name = (err as { name?: string })?.name ?? "";
          if (name === "BucketAlreadyOwnedByYou" || name === "BucketAlreadyExists") return;
          throw err;
        });
    }
    return this._ensured;
  }

  async put(key: string, data: Buffer | Uint8Array, contentType?: string): Promise<void> {
    await this.ensureBucket();
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!res.Body) throw new Error(`object not found: ${key}`);
    const buf = await res.Body.transformToByteArray();
    return Buffer.from(buf);
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

class LocalStore implements ObjectStore {
  private root = join(process.cwd(), "data", "storage");

  private path(key: string): string {
    const p = resolve(this.root, key);
    // Containment: the resolved path must stay under root, so a key with `..`
    // segments can't write/read outside the storage directory.
    if (p !== this.root && !p.startsWith(this.root + sep)) {
      throw new Error(`storage key escapes root: ${key}`);
    }
    return p;
  }

  async put(key: string, data: Buffer | Uint8Array, _contentType?: string): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.path(key));
    } catch {
      /* ignore missing */
    }
  }
}
