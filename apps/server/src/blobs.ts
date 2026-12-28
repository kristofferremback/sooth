import { rm } from "node:fs/promises"
import { join } from "node:path"
import { S3Client } from "bun"
import type { BlobConfig } from "./config"

export interface Blobs {
  put(key: string, bytes: Uint8Array): Promise<void>
  get(key: string): Promise<Uint8Array<ArrayBuffer>>
  /** Succeeds when there is nothing to delete. */
  delete(key: string): Promise<void>
}

export function createBlobs(config: BlobConfig): Blobs {
  if (config.kind === "directory") {
    return {
      put: async (key, bytes) => void (await Bun.write(join(config.path, key), bytes)),
      get: (key) => Bun.file(join(config.path, key)).bytes(),
      delete: (key) => rm(join(config.path, key), { force: true }),
    }
  }
  const s3 = new S3Client(config)
  return {
    put: async (key, bytes) => void (await s3.write(key, bytes, { type: "application/octet-stream" })),
    get: async (key) => new Uint8Array(await s3.file(key).arrayBuffer()),
    delete: (key) => s3.delete(key),
  }
}
