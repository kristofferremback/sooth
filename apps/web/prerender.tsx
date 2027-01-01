import { renderToStaticMarkup } from "react-dom/server"
import TurndownService from "turndown"

const ORIGIN = "https://sooth.seer.build"
const SKILL = "run-own-models"

// Where the stone goes depends on the window. There is none here, and no stone either.
globalThis.matchMedia ??= () => ({ matches: false }) as MediaQueryList

const { SITE, SiteFooter, SiteMenu } = await import("./src/site")
const { titleOf } = await import("./src/ui")

const markdown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" })
// Nothing to press, and nothing to see.
markdown.remove(["button", "svg" as "object"])

/**
 * Each page of the website as HTML, which the app replaces once it runs, and as Markdown, and what leads an agent to them.
 * `shell` is the page that the app fills in.
 */
export function prerender(shell: string): Map<string, Blob> {
  const files = new Map<string, Blob>()
  const add = (path: string, content: string, type: string) =>
    files.set(path, new Blob([content], { type: `${type};charset=utf-8` }))
  add("/app.html", shell, "text/html")

  for (const [path, { Page, description }] of Object.entries(SITE)) {
    const page = renderToStaticMarkup(<Page />)
    const menu = renderToStaticMarkup(<SiteMenu pathname={path} />)
    const footer = renderToStaticMarkup(<SiteFooter />)
    const root = `<div class="app"><header>${menu}</header><div id="page" class="page">${page}${footer}</div></div>`
    const title = titleOf(page.match(/<h1[^>]*>(.+?)<\/h1>/)![1]!)
    add(path === "/" ? "/index.html" : `${path}.html`, fill(shell, { path, title, description, root }), "text/html")
    // An agent that asks for the front page gets the overview.
    if (path === "/") continue
    const text = markdown.turndown(page.replaceAll('href="/', `href="${ORIGIN}/`))
    add(`${path}.md`, `${text}\n`, "text/markdown")
    if (path === "/own-models") addSkill(text)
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

  const urls = Object.keys(SITE).map((path) => `<url><loc>${ORIGIN}${path}</loc></url>`)
  const sitemap = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`
  add("/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n${sitemap}\n`, "application/xml")
  return files
}

function fill(shell: string, page: { path: string; title: string; description: string; root: string }): string {
  const { path, title, description, root } = page
  const url = ORIGIN + path
  const set = (content: string) => ({
    element: (meta: HTMLRewriterTypes.Element) => void meta.setAttribute("content", content),
  })
  return new HTMLRewriter()
    .on("title", { element: (element) => void element.setInnerContent(title, { html: true }) })
    .on("meta[name=description]", set(description))
    .on("meta[property='og:title']", set(title))
    .on("meta[property='og:description']", set(description))
    .on("meta[name=robots]", {
      element(element) {
        element.replace(`<link rel="canonical" href="${url}"><meta property="og:url" content="${url}">`, { html: true })
      },
    })
    .on("#root", { element: (element) => void element.setInnerContent(root, { html: true }) })
    .on("noscript", { element: (element) => void element.remove() })
    .transform(shell)
}
