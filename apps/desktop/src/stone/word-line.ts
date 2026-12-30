import type { LineWord } from "./line-words"
import { follow, moves } from "@sooth/web/stone-motion"

const STAGGER_MS = 70
const STAGGERED = 6
const GLIDE_MS = 190
/** Of the fade at its ends, in the style sheet too. */
const FADE = 36
const FADE_AT_END = 0.4

interface Word {
  index: number
  span: HTMLSpanElement
  left: number
  width: number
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

  show(latest: LineWord[]): void {
    const first = latest[0]?.index ?? 0
    const end = latest.at(-1)?.index ?? -1
    this.words = this.words.filter((word) => {
      const stays = word.index >= first && word.index <= end
      if (!stays) word.span.remove()
      return stays
    })
    if (!this.words.length) this.glided = 0
    // A guess with fewer words brings back older ones, which have long glided out.
    const next = latest.filter(({ index }) => index >= (this.words[0]?.index ?? 0))
    const known = this.words.length
    const changed: Word[] = []
    for (const [i, { index, text, settled, tidied }] of next.entries()) {
      let word = this.words[i]
      if (!word) {
        word = { index, span: document.createElement("span"), left: 0, width: 0 }
        const turn = Math.max(0, i - Math.max(known, next.length - STAGGERED))
        word.span.style.animationDelay = `${turn * STAGGER_MS}ms`
        this.words.push(word)
        this.track.append(word.span)
      }
      if (word.span.textContent !== text) {
        word.span.textContent = text
        changed.push(word)
      }
      word.span.classList.toggle("settled", settled)
      word.span.classList.toggle("tidied", tidied)
    }
    for (const word of changed) word.width = word.span.offsetWidth
    let left = this.words[0]?.left ?? 0
    for (const word of this.words) {
      if (word.left !== left || !word.span.style.left) word.span.style.left = `${left}px`
      word.left = left
      left += word.width + 4.5
    }
    this.element.classList.toggle("empty", !this.words.length)
    // Many at once, as after a lost connection: only the last of them glide in.
    this.glided = Math.max(this.glided, this.goal() - this.width)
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
    this.element.style.setProperty("--faded", `${Math.min(1, this.glided / FADE)}`)
  }
}
