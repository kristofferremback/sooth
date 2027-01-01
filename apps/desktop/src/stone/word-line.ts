import { type LineWord, takePlaces } from "./line-words"
import { follow, moves } from "@sooth/web/stone-motion"

const STAGGER_MS = 70
const STAGGERED = 6
const GLIDE_MS = 190
/** Of the fade at its ends, in the style sheet too. */
const FADE = 36
const FADE_AT_END = 0.4
const SPACE = 4.5

interface Word {
  span: HTMLSpanElement
  left: number
  width: number
  /** Between it and the next one. */
  space: number
}

/** One line of words that glides along as they come. The style sheet makes them appear and change. */
export class WordLine {
  private readonly track = document.createElement("div")
  private words: Word[] = []
  private glided = 0
  private width = 0

  constructor(readonly element: HTMLElement) {
    this.track.className = "track"
    element.append(this.track)
  }

  show(next: LineWord[], rightToLeft = false): void {
    this.element.classList.toggle("mirrored", rightToLeft)
    const shown = this.words
    const places = takePlaces(
      shown.map(({ span }) => span.textContent),
      next.map(({ text }) => text),
    )
    const known = places.findLastIndex((place) => place !== null)
    const stays = known < 0 ? null : shown[places[known]!]!
    const stoodAt = stays?.left ?? 0
    const start = shown[0]?.left ?? 0
    const changed: Word[] = []
    this.words = next.map(({ text, settled, above, spaced }, i) => {
      const place = places[i] ?? null
      const word =
        place === null ? { span: document.createElement("span"), left: 0, width: 0, space: 0 } : shown[place]!
      if (place === null) {
        const turn = Math.max(0, i - Math.max(known + 1, next.length - STAGGERED))
        word.span.style.animationDelay = `${turn * STAGGER_MS}ms`
        this.track.append(word.span)
      }
      if (word.span.textContent !== text) {
        word.span.textContent = text
        changed.push(word)
      }
      word.space = spaced ? SPACE : 0
      word.span.classList.toggle("settled", settled)
      word.span.classList.toggle("above", above)
      return word
    })
    for (const word of shown) if (!this.words.includes(word)) word.span.remove()
    for (const word of changed) word.width = word.span.offsetWidth
    const widthOf = (words: Word[]) => words.reduce((sum, { width, space }) => sum + width + space, 0)
    let left = start
    // Once the start can't be seen any more, the last word that was there already stays where it is, so that changing
    // the ones before it doesn't move what someone reads. Unless too little is left to read.
    if (stays && this.glided > start) {
      left = stoodAt - widthOf(this.words.slice(0, known))
      const gap = this.glided + this.width - left - widthOf(this.words)
      if (gap > this.width / 2) left += gap
      left = Math.min(left, this.glided)
    }
    if (!stays) left = this.glided = 0
    for (const word of this.words) {
      if (word.left !== left || !word.span.style.left) word.span.style.left = `${left}px`
      word.left = left
      left += word.width + word.space
    }
    this.element.classList.toggle("empty", !this.words.length)
    // Many at once, as after a lost connection: only the last of them glide in.
    if (this.width) this.glided = Math.max(this.glided, this.goal() - this.width)
    this.place()
  }

  /** Shows its end at once, as nobody saw how it got there. */
  setWidth(width: number): void {
    if (this.width === width) return
    this.width = width
    this.element.style.width = `${width}px`
    this.glided = Math.max(this.glided, this.goal())
    this.place()
  }

  /** Where the last word is clear of the fade. */
  private goal(): number {
    const last = this.words.at(-1)
    return last ? Math.max(0, last.left + last.width + (FADE * FADE_AT_END) / 2 - this.width) : 0
  }

  /** False when it is where it should be. */
  step(ms: number): boolean {
    // Never back: a word less leaves a gap, which the next one fills.
    const away = this.goal() - this.glided
    if (away <= 0) return false
    this.glided += moves() && away > 0.3 ? away * follow(ms, GLIDE_MS) : away
    this.place()
    return true
  }

  private place(): void {
    this.track.style.transform = `translateX(${-this.glided}px)`
    this.element.style.setProperty("--faded", `${Math.min(1, (this.glided - (this.words[0]?.left ?? 0)) / FADE)}`)
  }
}
