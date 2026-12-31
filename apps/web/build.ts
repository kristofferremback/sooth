import { mkdir, readdir, rm } from "node:fs/promises"
import { join } from "node:path"

const DIST = join(import.meta.dir, "dist")
const SOURCE = join(import.meta.dir, "src")
/** Copied as they are. The font has the start of its SHA-256 in its name, like the hashes Bun gives the rest. */
const PUBLIC = join(SOURCE, "public")
const HTML = "/index.html"
/** The pages the app knows. Anything else is a 404, which the app shows too. */
const PATHS = [
  "/",
  "/words",
  "/settings",
  "/device",
  "/usage",
  "/transparency",
  "/privacy",
  "/download",
  "/delete-account",
  "/recovery-key",
  "/connect",
]

/** Every file of the built app by its URL path. */
export type WebFiles = Map<string, Blob>

/** @hpke/core imports it only where there is no Web Crypto. Bun would add 500 kB to replace it in a browser. */
export const withoutNodeCrypto: Bun.BunPlugin = {
  name: "without-node-crypto",
  setup: (build) => void build.onResolve({ filter: /^crypto$/ }, ({ path }) => ({ path, external: true })),
}

/** A Docker build has no Git and is told. Empty when nobody told it. */
export async function builtFrom(): Promise<string> {
  if (process.env.COMMIT) return process.env.COMMIT
  const git = await Bun.$`git describe --always --dirty --abbrev=40 '--exclude=*'`.cwd(SOURCE).nothrow().quiet()
  return git.exitCode === 0 ? git.text().trim() : ""
}

async function buildWeb(): Promise<WebFiles> {
  const { outputs } = await Bun.build({
    entrypoints: [join(SOURCE, "index.html")],
    publicPath: "/",
    naming: { asset: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]" },
    minify: true,
    external: ["*.woff2"],
    plugins: [withoutNodeCrypto],
    jsx: { runtime: "automatic", development: false },
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.COMMIT": JSON.stringify(await builtFrom()),
    },
  })
  const files: WebFiles = new Map(outputs.map((output) => [output.path.replace(/^\.?\/?/, "/"), output]))
  return new Map([...files, ...(await readFiles(PUBLIC))])
}

/** Runs `bun run build` in its own process: Bun 1.3.14 can't resolve workspace packages in a second build in one. */
export async function buildDist(): Promise<void> {
  await Bun.$`bun run build`.cwd(import.meta.dir).quiet()
}

/** What `bun run build` wrote. */
export async function readWeb(): Promise<WebFiles> {
  const files = await readFiles(DIST).catch(() => null)
  if (!files?.has(HTML)) throw new Error("The web app isn't built. Run `bun run build` first.")
  return files
}

async function readFiles(directory: string): Promise<WebFiles> {
  // A browser shows a script that is text, and downloads any other.
  const typeOf = (name: string) => (name.endsWith(".sh") ? { type: "text/plain;charset=utf-8" } : undefined)
  return new Map((await readdir(directory)).map((name) => [`/${name}`, Bun.file(join(directory, name), typeOf(name))]))
}

interface SignInFailure {
  error: { status: number; code: string; message: string }
  /** The path that signing in was for. */
  next: string
}

/** Answers the HTML routes. `failure` puts the page in the state where Google sign-in was refused or failed. */
export function serveWeb(getFiles: (path: string) => WebFiles | Promise<WebFiles>) {
  return async (req: Request, failure?: SignInFailure): Promise<Response> => {
    const { pathname } = new URL(req.url)
    const files = await getFiles(pathname)
    const file = pathname !== HTML && files.get(pathname)
    if (file) {
      const hashed = /-[0-9a-z]{8}\.\w+$/.test(pathname)
      const caching = hashed ? "public, max-age=31536000, immutable" : "no-cache"
      return compressed(req, file, { "cache-control": caching })
    }
    let html = await files.get(HTML)!.text()
    if (failure) {
      const { error, next } = failure
      const data = `data-code="${error.code}" data-next="${Bun.escapeHTML(next)}"`
      const meta = `<meta name="sign-in-error" ${data} content="${Bun.escapeHTML(error.message)}">`
      html = html.replace("</head>", () => `${meta}</head>`)
    }
    const status = failure?.error.status ?? (PATHS.includes(pathname) ? 200 : 404)
    const page = new Blob([html], { type: "text/html;charset=utf-8" })
    return compressed(req, page, { "cache-control": "no-store" }, status)
  }
}

async function compressed(
  req: Request,
  file: Blob,
  headers: Record<string, string>,
  status = 200,
): Promise<Response> {
  const compressible = /^(text|image\/svg)|javascript/.test(file.type)
  if (!compressible || !req.headers.get("accept-encoding")?.includes("gzip")) {
    return new Response(file, { status, headers: { ...headers, "content-type": file.type } })
  }
  return new Response(Bun.gzipSync(await file.arrayBuffer()), {
    status,
    headers: { ...headers, "content-type": file.type, "content-encoding": "gzip", vary: "accept-encoding" },
  })
}

if (import.meta.main) {
  const files = await buildWeb()
  await rm(DIST, { recursive: true, force: true })
  await mkdir(DIST, { recursive: true })
  for (const [path, file] of files) await Bun.write(join(DIST, path), file)
}
