import { readdir, rm } from "node:fs/promises"
import { join, relative } from "node:path"
import { S3Client } from "bun"
import type { BlobConfig } from "./config"

export interface Blobs {
  put(key: string, bytes: Uint8Array): Promise<void>
  get(key: string): Promise<Uint8Array<ArrayBuffer>>
  /** Succeeds when there is nothing to delete. */
  delete(key: string): Promise<void>
  /** Every key that starts with `folder`, which ends with a slash. */
  list(folder: string): Promise<string[]>
}

export function createBlobs(config: BlobConfig): Blobs {
  if (config.kind === "directory") {
    return {
      put: async (key, bytes) => void (await Bun.write(join(config.path, key), bytes)),
      get: (key) => Bun.file(join(config.path, key)).bytes(),
      delete: (key) => rm(join(config.path, key), { force: true }),
      list: async (folder) => {
        const entries = await readdir(join(config.path, folder), { recursive: true, withFileTypes: true }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return []
            throw error
          },
        )
        return entries
          .filter((entry) => entry.isFile())
          .map((entry) => relative(config.path, join(entry.parentPath, entry.name)))
      },
    }
  }
  const s3 = new S3Client(config)
  return {
    put: async (key, bytes) => void (await s3.write(key, bytes, { type: "application/octet-stream" })),
    get: async (key) => new Uint8Array(await s3.file(key).arrayBuffer()),
    delete: (key) => s3.delete(key),
    list: async (folder) => {
      const keys: string[] = []
      for (let startAfter: string | undefined; ; startAfter = keys.at(-1)) {
        const { contents = [], isTruncated } = await s3.list({ prefix: folder, startAfter })
        keys.push(...contents.map(({ key }) => key))
        if (!isTruncated) return keys
      }
    },
  }
}
