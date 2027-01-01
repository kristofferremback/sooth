import { mkdir, readdir, rm } from "node:fs/promises"
import { join, relative } from "node:path"
import { prerender } from "./prerender"

const DIST = join(import.meta.dir, "dist")
const SOURCE = join(import.meta.dir, "src")
/** Copied as they are. The font has the start of its SHA-256 in its name, like the hashes Bun gives the rest. */
const PUBLIC = join(SOURCE, "public")
/** What the app fills in, where there is no page of the website. */
const SHELL = "/app.html"
/** The pages of the app beside its first. Other addresses are a 404, which the app shows too, unless the website has them. */
const APP_PATHS = [
  "/app/words",
  "/app/settings",
  "/app/usage",
  "/app/device",
  "/app/delete-account",
  "/app/recovery-key",
  "/app/connect",
]

/** For agents, which start at the address of the site. */
const OVERVIEW = "/llms.txt"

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
  const pages = prerender(await files.get("/index.html")!.text())
  return new Map([...files, ...pages, ...(await readFiles(PUBLIC))])
}

/** Runs `bun run build` in its own process: Bun 1.3.14 can't resolve workspace packages in a second build in one. */
export async function buildDist(): Promise<void> {
  await Bun.$`bun run build`.cwd(import.meta.dir).quiet()
}

/** What `bun run build` wrote. */
export async function readWeb(): Promise<WebFiles> {
  const files = await readFiles(DIST).catch(() => null)
  if (!files?.has(SHELL)) throw new Error("The web app isn't built. Run `bun run build` first.")
  return files
}

async function readFiles(directory: string): Promise<WebFiles> {
  const typeOf = (name: string) => {
    // A browser shows a script that is text, and downloads any other.
    if (name.endsWith(".sh")) return { type: "text/plain;charset=utf-8" }
    // Bun leaves the charset out, and then a browser gets the apostrophes wrong.
    if (name.endsWith(".md")) return { type: "text/markdown;charset=utf-8" }
  }
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  const names = entries.filter((entry) => entry.isFile()).map((entry) => relative(directory, join(entry.parentPath, entry.name)))
  return new Map(names.map((name) => [`/${name}`, Bun.file(join(directory, name), typeOf(name))]))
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
    const file = !pathname.endsWith(".html") && files.get(pathname)
    if (file) {
      const hashed = /-[0-9a-z]{8}\.\w+$/.test(pathname)
      const caching = hashed ? "public, max-age=31536000, immutable" : "no-cache"
      return compressed(req, file, { "cache-control": caching })
    }
    const asMarkdown = pathname === "/" ? OVERVIEW : `${pathname}.md`
    const markdown = files.get(asMarkdown)
    const headers: Record<string, string> = { "cache-control": "no-store" }
    if (markdown) {
      headers.vary = "accept"
      headers.link = `<${OVERVIEW}>; rel="describedby"; type="text/plain", <${asMarkdown}>; rel="alternate"; type="text/markdown"`
      if (!failure && req.headers.get("accept")?.includes("text/markdown")) {
        return compressed(req, new Blob([markdown], { type: "text/markdown;charset=utf-8" }), headers)
      }
    }
    const ownPage = files.get(pathname === "/" ? "/index.html" : pathname === "/index" ? "" : `${pathname}.html`)
    let html = await (ownPage ?? files.get(SHELL)!).text()
    if (failure) {
      const { error, next } = failure
      const data = `data-code="${error.code}" data-next="${Bun.escapeHTML(next)}"`
      const meta = `<meta name="sign-in-error" ${data} content="${Bun.escapeHTML(error.message)}">`
      html = html.replace("</head>", () => `${meta}</head>`)
    }
    const status = failure?.error.status ?? (ownPage || APP_PATHS.includes(pathname) ? 200 : 404)
    const page = new Blob([html], { type: "text/html;charset=utf-8" })
    return compressed(req, page, headers, status)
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
    headers: {
      ...headers,
      "content-type": file.type,
      "content-encoding": "gzip",
      vary: [headers.vary, "accept-encoding"].filter(Boolean).join(", "),
    },
  })
}

if (import.meta.main) {
  const files = await buildWeb()
  await rm(DIST, { recursive: true, force: true })
  await mkdir(DIST, { recursive: true })
  for (const [path, file] of files) await Bun.write(join(DIST, path), file)
}
