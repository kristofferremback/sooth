import { moves } from "@sooth/web/stone-motion"

const LIST_ITEM = /^\s*(-|\d+\.) /

/** The text as it would be typed now. It follows the end unless someone has scrolled up. */
export class WrittenText {
  private readonly lines = document.createElement("div")
  private shown = ""
  private following = true

  constructor(readonly element: HTMLElement) {
    this.lines.className = "lines"
    element.append(this.lines)
    element.addEventListener("wheel", () => {
      requestAnimationFrame(() => {
        this.following = element.scrollTop + element.clientHeight >= element.scrollHeight - 2
      })
    })
  }

  get height(): number {
    return this.lines.offsetHeight
  }

  clear(): void {
    this.shown = ""
    this.following = true
    this.lines.replaceChildren()
  }

  show(text: string): void {
    if (text === this.shown) return
    this.shown = text
    const parts = text.split("\n")
    const written = [...parts.keys()].filter((at) => parts[at]!.trim())
    for (const [i, at] of written.entries()) {
      const line = (this.lines.children[i] as HTMLElement | undefined) ?? document.createElement("p")
      line.dir = "auto"
      line.classList.toggle("apart", i > 0 && written[i - 1] !== at - 1)
      write(line, parts[at]!)
      if (!line.parentElement) this.lines.append(line)
    }
    while (this.lines.children.length > written.length) this.lines.lastElementChild!.remove()
  }

  follow(smoothly: boolean): void {
    if (!this.following) return
    this.element.scrollTo({ top: this.element.scrollHeight, behavior: smoothly && moves() ? "smooth" : "instant" })
  }
}

/** Only what is new appears, the rest stays as it is. */
function write(line: HTMLElement, text: string): void {
  const marker = LIST_ITEM.exec(text)?.[1] ?? ""
  const shown = marker ? text.trimStart().slice(marker.length + 1) : text
  const old = line.dataset.marker === marker ? line.dataset.text! : ""
  if (line.dataset.text === shown && line.dataset.marker === marker) return
  Object.assign(line.dataset, { text: shown, marker })
  let same = 0
  while (same < old.length && old[same] === shown[same]) same++
  const added = document.createElement("span")
  added.className = "new"
  added.textContent = shown.slice(same)
  line.replaceChildren(shown.slice(0, same), added)
}
