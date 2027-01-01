import { z } from "zod"

const text = z.string().trim().min(1)
const flag = z.stringbool().default(false)

const envSchema = z.object({
  BASE_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3000"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  AUTH_DISABLED: flag,
  SESSION_SECRET: z.string().min(32).optional(),
  WORKOS_API_KEY: text.optional(),
  WORKOS_CLIENT_ID: text.optional(),
  OWNER_EMAILS: z.string().default(""),
  FREE_MONTHLY_USD: z.coerce.number().min(0).default(0),
  OPENROUTER_API_KEY: text,
  ELEVENLABS_API_KEY: text.optional(),
  DEEPGRAM_API_KEY: text.optional(),
  ASSEMBLYAI_API_KEY: text.optional(),
  SONIOX_API_KEY: text.optional(),
  S3_BUCKET: text.optional(),
  S3_ENDPOINT: text.optional(),
  S3_REGION: text.optional(),
  S3_ACCESS_KEY_ID: text.optional(),
  S3_SECRET_ACCESS_KEY: text.optional(),
  BLOB_DIR: text.optional(),
})

export type ProviderKeys = { elevenlabs?: string; deepgram?: string; assemblyai?: string; soniox?: string }
export type BlobConfig =
  | { kind: "s3"; bucket: string; endpoint: string; region: string; accessKeyId: string; secretAccessKey: string }
  | { kind: "directory"; path: string }
export type AuthConfig =
  { kind: "workos"; sessionSecret: string; apiKey: string; clientId: string } | { kind: "disabled" }

export interface Config {
  /** Origin only, without a trailing slash. */
  baseUrl: string
  port: number
  databaseUrl: string
  auth: AuthConfig
  ownerEmails: string[]
  /** What everyone who wasn't invited may cost in a month, together. With 0 anyone else gets on the waitlist. */
  freeMonthlyUsd: number
  openRouterKey: string
  providerKeys: ProviderKeys
  blobs: BlobConfig
}

export class ConfigError extends Error {}

export function parseConfig(source: Record<string, string | undefined>): Config {
  const filled = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""))
  const parsed = envSchema.safeParse(filled)
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".")))]
    throw new ConfigError(`Missing or invalid environment variables: ${names.join(", ")}`)
  }
  const env = parsed.data
  const baseUrl = new URL(env.BASE_URL).origin
  const local = !baseUrl.startsWith("https:")
  const ownerEmails = env.OWNER_EMAILS.toLowerCase()
    .split(",")
    .map((email) => email.trim())
    .filter(Boolean)

  const providerKeys: ProviderKeys = {
    elevenlabs: env.ELEVENLABS_API_KEY,
    deepgram: env.DEEPGRAM_API_KEY,
    assemblyai: env.ASSEMBLYAI_API_KEY,
    soniox: env.SONIOX_API_KEY,
  }
  if (!Object.values(providerKeys).some(Boolean)) {
    throw new ConfigError(
      "Set at least one of ELEVENLABS_API_KEY, DEEPGRAM_API_KEY, ASSEMBLYAI_API_KEY and SONIOX_API_KEY",
    )
  }

  return {
    baseUrl,
    port: env.PORT,
    databaseUrl: env.DATABASE_URL,
    auth: parseAuth(env, local, ownerEmails),
    ownerEmails,
    freeMonthlyUsd: env.FREE_MONTHLY_USD,
    openRouterKey: env.OPENROUTER_API_KEY,
    providerKeys,
    blobs: parseBlobs(env, local),
  }
}

type Env = z.infer<typeof envSchema>

function parseAuth(env: Env, local: boolean, ownerEmails: string[]): AuthConfig {
  if (env.AUTH_DISABLED) {
    if (!local) throw new ConfigError("AUTH_DISABLED is for local development and can't be used with an https BASE_URL")
    return { kind: "disabled" }
  }
  const { SESSION_SECRET: sessionSecret, WORKOS_API_KEY: apiKey, WORKOS_CLIENT_ID: clientId } = env
  if (!sessionSecret || !apiKey || !clientId || !ownerEmails.length) {
    throw new ConfigError("Set SESSION_SECRET (32+ characters), WORKOS_API_KEY, WORKOS_CLIENT_ID and OWNER_EMAILS")
  }
  return { kind: "workos", sessionSecret, apiKey, clientId }
}

type BlobEnv = Record<string, unknown> & {
  [name in `S3_${"BUCKET" | "ENDPOINT" | "REGION" | "ACCESS_KEY_ID" | "SECRET_ACCESS_KEY"}` | "BLOB_DIR"]?: string
}

export function parseBlobs(env: BlobEnv, local: boolean): BlobConfig {
  const { S3_BUCKET: bucket, S3_ENDPOINT: endpoint, S3_REGION: region } = env
  const { S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey, BLOB_DIR: path } = env
  if (path) {
    if (bucket) throw new ConfigError("Set either S3_* or BLOB_DIR, not both")
    if (!local) throw new ConfigError("BLOB_DIR is for local development and can't be used with an https BASE_URL")
    return { kind: "directory", path }
  }
  if (!bucket || !endpoint || !region || !accessKeyId || !secretAccessKey) {
    throw new ConfigError(
      "Set S3_BUCKET, S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or BLOB_DIR for local use",
    )
  }
  return { kind: "s3", bucket, endpoint, region, accessKeyId, secretAccessKey }
}
