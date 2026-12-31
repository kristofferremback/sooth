import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

const modelSchema = z.object({ url: z.url(), model: z.string().min(1), apiKey: z.string() })
const configSchema = z.object({
  /** What the owner's devices call this computer. */
  name: z.string().min(1).max(80),
  /** Where their devices reach it, which can be a proxy in front of it. */
  url: z.url({ protocol: /^https?$/ }),
  port: z.int().min(0).max(65_535),
  /** With its own certificate. Without, whoever is in between can read along, unless a proxy or a VPN sees to that. */
  tls: z.boolean(),
  speech: modelSchema,
  text: modelSchema.extend({
    /** What it takes for this model not to think first. */
    extra: z.record(z.string(), z.unknown()),
    prompts: z.enum(["full", "brief"]),
  }),
  /** Whose accounts the devices have. */
  server: z.url(),
})
export type GatewayConfig = z.infer<typeof configSchema>

const linksSchema = z.array(z.object({ name: z.string(), hash: z.string(), createdAt: z.number() }))
export type Link = z.infer<typeof linksSchema>[number]

/** Everything that the gateway keeps. Only the user that it runs as can read it. */
export class Home {
  constructor(readonly dir = process.env.SOOTH_GATEWAY_DIR || join(homedir(), ".config", "sooth-gateway")) {
    mkdirSync(this.recordings, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  }

  get recordings(): string {
    return join(this.dir, "recordings")
  }

  /** Null before `setup`. */
  config(): GatewayConfig | null {
    return this.read("config.json", configSchema)
  }

  saveConfig(config: GatewayConfig): void {
    this.write("config.json", JSON.stringify(config, null, 2))
  }

  links(): Link[] {
    return this.read("links.json", linksSchema) ?? []
  }

  /** Gives the secret, which is nowhere else after this. */
  addLink(name: string): string {
    const secret = randomBytes(32).toString("base64url")
    const others = this.links().filter((link) => link.name !== name)
    this.saveLinks([...others, { name, hash: hashOf(secret), createdAt: Date.now() }])
    return secret
  }

  removeLink(name: string): boolean {
    const links = this.links()
    const rest = links.filter((link) => link.name !== name)
    if (rest.length === links.length) return false
    this.saveLinks(rest)
    return true
  }

  /** Reads them anew each time, so that a link that is removed stops at once. */
  findLink(secret: string): Link | null {
    const hash = Buffer.from(hashOf(secret))
    return this.links().find((link) => timingSafeEqual(Buffer.from(link.hash), hash)) ?? null
  }

  write(name: string, content: string): void {
    const path = join(this.dir, name)
    writeFileSync(`${path}.new`, content, { mode: 0o600 })
    renameSync(`${path}.new`, path)
  }

  private saveLinks(links: Link[]): void {
    this.write("links.json", JSON.stringify(links, null, 2))
  }

  private read<T extends z.ZodType>(name: string, schema: T): z.infer<T> | null {
    const path = join(this.dir, name)
    if (!existsSync(path)) return null
    const parsed = schema.safeParse(JSON.parse(readFileSync(path, "utf8")))
    if (parsed.success) return parsed.data
    const fields = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")
    throw new Error(`${path} isn't right: ${fields}. Fix it, or run \`sooth-gateway setup\` again.`)
  }
}

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex")
