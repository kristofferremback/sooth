import type { ComponentType } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import TurndownService from "turndown"

const ORIGIN = "https://sooth.seer.build"
const SKILL = "run-own-models"

// Where the stone goes depends on the window. There is none here, and no stone either.
globalThis.matchMedia ??= () => ({ matches: false }) as MediaQueryList

const { Download } = await import("./src/download")
const { Privacy } = await import("./src/privacy")
const { RunModels } = await import("./src/run-models")
const { Transparency } = await import("./src/transparency")

/** The pages that say something to anyone, also to whoever runs no scripts. */
const PAGES: Record<string, ComponentType> = {
  "/own-models": RunModels,
  "/download": Download,
  "/transparency": Transparency,
  "/privacy": Privacy,
}

const markdown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" })
// Nothing to press, and nothing to see.
markdown.remove(["button", "svg" as "object"])

/** Each page as HTML, which the app replaces once it runs, and as Markdown, and what leads an agent to them. */
export function prerender(html: string): Map<string, Blob> {
  const files = new Map<string, Blob>()
  const add = (path: string, content: string, type: string) =>
    files.set(path, new Blob([content], { type: `${type};charset=utf-8` }))

  for (const [path, Page] of Object.entries(PAGES)) {
    const page = renderToStaticMarkup(<Page />)
    const root = `<div class="app"><header><a class="brand" href="/">Sooth</a></header><div class="page">${page}</div></div>`
    add(
      `${path}.html`,
      html.replace('<div id="root">', () => `<div id="root">${root}`),
      "text/html",
    )
    const text = markdown.turndown(page.replaceAll('href="/', `href="${ORIGIN}/`))
    add(`${path}.md`, `${text}\n`, "text/markdown")
    if (Page === RunModels) addSkill(text)
  }

  function addSkill(text: string) {
    const description =
      "Run your own speech and text models for Sooth, the dictation app, on a Linux or macOS computer. Use when someone wants to dictate with local or self-hosted models."
    const skill = `---\nname: ${SKILL}\ndescription: ${description}\n---\n\n${text}\n`
    const url = `/.well-known/agent-skills/${SKILL}/SKILL.md`
    const digest = `sha256:${new Bun.CryptoHasher("sha256").update(skill).digest("hex")}`
    const index = {
      $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
      skills: [{ name: SKILL, type: "skill-md", description, url, digest }],
    }
    add(url, skill, "text/markdown")
    add("/.well-known/agent-skills/index.json", JSON.stringify(index), "application/json")
  }

  const urls = ["/", ...Object.keys(PAGES)].map((path) => `<url><loc>${ORIGIN}${path}</loc></url>`)
  const sitemap = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`
  add("/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n${sitemap}\n`, "application/xml")
  return files
}
