import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { BlobStore, S3Env } from '@handbrake/core';

/** Screenshot keys are run-scoped so a run's evidence is one prefix in the bucket. */
export function screenshotKey(
  runId: string,
  stepIndex: number,
  kind: 'after' | 'approval',
): string {
  return `runs/${runId}/steps/${String(stepIndex).padStart(3, '0')}-${kind}.png`;
}

/**
 * MinIO locally, real S3 in production -- the only difference is the endpoint
 * and `forcePathStyle`, which is why the swap is an env change rather than a
 * code change.
 */
export class S3BlobStore implements BlobStore {
  private readonly client: S3Client;

  constructor(private readonly env: S3Env) {
    this.client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY,
        secretAccessKey: env.S3_SECRET_KEY,
      },
    });
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.env.S3_BUCKET,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async get(key: string): Promise<{ body: Uint8Array; contentType: string } | null> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({ Bucket: this.env.S3_BUCKET, Key: key }),
      );
      if (!response.Body) return null;
      const bytes = await response.Body.transformToByteArray();
      return { body: bytes, contentType: response.ContentType ?? 'application/octet-stream' };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async healthy(): Promise<boolean> {
    try {
      // A miss is a successful round trip: it proves credentials and
      // reachability without needing a known object to exist.
      await this.get('__health__');
      return true;
    } catch {
      return false;
    }
  }
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const name = 'name' in error ? String(error.name) : '';
  return name === 'NoSuchKey' || name === 'NotFound';
}

/**
 * Filesystem-backed equivalent, used by `pnpm demo`.
 *
 * The headless CLI has to prove the full loop with nothing else running, and
 * requiring a MinIO container just to write a PNG would defeat that.
 */
export class LocalBlobStore implements BlobStore {
  constructor(private readonly root: string) {}

  private path(key: string): string {
    // Keys are generated internally, but a traversal check costs nothing and
    // this class writes to the developer's filesystem.
    const target = resolve(join(this.root, key));
    if (!target.startsWith(resolve(this.root))) {
      throw new Error(`refusing to write outside the blob root: ${key}`);
    }
    return target;
  }

  async put(key: string, body: Uint8Array, _contentType: string): Promise<void> {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body);
  }

  async get(key: string): Promise<{ body: Uint8Array; contentType: string } | null> {
    try {
      const body = await readFile(this.path(key));
      return { body: new Uint8Array(body), contentType: 'image/png' };
    } catch {
      return null;
    }
  }

  /** Where a CLI run's screenshots landed, for the closing log line. */
  locationOf(key: string): string {
    return this.path(key);
  }
}

/** Discards everything. Used in tests that do not care about pixels. */
export class NullBlobStore implements BlobStore {
  async put(): Promise<void> {}
  async get(): Promise<null> {
    return null;
  }
}
