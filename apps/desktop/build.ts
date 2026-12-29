import { cp, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { builtFrom, withoutNodeCrypto } from "@sooth/web"

const SOURCE = join(import.meta.dir, "src")
const DIST = join(import.meta.dir, "dist")
const PAGES = join(DIST, "pages")

const define = {
  "process.env.NODE_ENV": '"production"',
  "process.env.COMMIT": JSON.stringify(await builtFrom()),
}

/** Everything the packaged app is made of, except for Electron. */
async function build(): Promise<void> {
  await rm(DIST, { recursive: true, force: true })
  await mkdir(PAGES, { recursive: true })
  await Promise.all([
    Bun.build({
      entrypoints: [join(SOURCE, "main/index.ts")],
      outdir: DIST,
      naming: "main.js",
      target: "node",
      format: "cjs",
      external: ["electron"],
      define,
    }),
    Bun.build({
      entrypoints: [join(SOURCE, "stone-preload.ts"), join(SOURCE, "window-preload.ts")],
      outdir: DIST,
      target: "node",
      format: "cjs",
      external: ["electron"],
    }),
    Bun.build({
      entrypoints: [join(SOURCE, "stone/index.html"), join(SOURCE, "window/index.html")],
      root: SOURCE,
      outdir: PAGES,
      publicPath: "/",
      naming: { entry: "[dir]/[name].[ext]", asset: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]" },
      minify: true,
      external: ["*.woff2"],
      plugins: [withoutNodeCrypto],
      jsx: { runtime: "automatic", development: false },
      define,
    }),
    cp(join(SOURCE, "stone/worklet.js"), join(PAGES, "stone/worklet.js")),
    cp(join(import.meta.dir, "../web/src/public"), PAGES, { recursive: true }),
    cp(join(import.meta.dir, "assets"), DIST, { recursive: true }),
  ])
  const { productName, version: unreleased } = await Bun.file(join(import.meta.dir, "package.json")).json()
  const version = process.env.VERSION || unreleased
  await Bun.write(join(DIST, "package.json"), JSON.stringify({ name: "sooth", productName, version, main: "main.js" }))
  await buildHelper()
}

/** Needs Xcode's command line tools, or on Linux gcc with libx11-dev, libxi-dev and libxtst-dev. */
async function buildHelper(): Promise<void> {
  const helper = join(import.meta.dir, "helper")
  const program = join(DIST, "sooth-helper")
  if (process.platform === "darwin") {
    const sources = await Array.fromAsync(new Bun.Glob("*.swift").scan({ cwd: join(helper, "mac"), absolute: true }))
    await Bun.$`xcrun swiftc -O -swift-version 5 -target arm64-apple-macos13.0 ${sources} -o ${program}`
    const panel = ["-target", "arm64-apple-macos13.0", "-framework", "AppKit", join(helper, "mac/panel.m")]
    await Bun.$`xcrun clang -bundle -fobjc-arc -O2 -Wall ${panel} -o ${join(DIST, "sooth-panel.node")}`
  } else {
    await Bun.$`cc -O2 -Wall -Wextra ${join(helper, "x11/helper.c")} -o ${program} -lX11 -lXi -lXtst`
  }
}

await build()
