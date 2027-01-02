import { mix } from "@sooth/client/one-stone"
import { isRightToLeft } from "@sooth/protocol/writing"
import type { Rect, StoneSize, StoneState, StoneView, Words } from "../shared"
import { lineWords } from "./line-words"
import { BEND, LONG, moves, RIM, STONE, StoneMotion } from "@sooth/web/stone-motion"
import { WordLine } from "./word-line"
import { WrittenText } from "./written-text"

const CARD = 440
const CORNER = 24
const SIDE = 18
/** Between the stone and the words beside it. */
const GAP = 8
const NOTE_GAP = 12
/** Of the whole card. */
const MOST_HEIGHT = 340
/** What the largest size adds even before anything is written. */
const LEAST_RISE = 60
/** Around the long stone, for leaning, stretching and hopping. */
const PAD = 18

/** A pointer on its way to somewhere else doesn't wake him, and one that slips off for a moment doesn't lose him. */
const REACH_AFTER_MS = 150
const LEAVE_AFTER_MS = 250
/** How long a size that was chosen at rest shows what it will look like. */
const SAMPLE_MS = 2_000
const SAMPLE: Words = {
  settled: "Your words, as they will be typed.\n\nThey grow while you talk.",
  partial: "",
  tidied: null,
}

const MORPH_MS = 240
const MORPH = bezier(0.3, 0, 0.2, 1)
/** How long the words take to slide into the mouth, slowly at first, as they have to get going. */
const EAT_MS = 470
const SWALLOW = bezier(0.5, 0, 0.8, 0.6)

const SIZE_LABELS: Record<StoneSize, string> = {
  minimal: "Show words",
  small: "Show everything",
  full: "Hide words",
}

/** What moves. Places are from where the stone rests. */
interface Shape {
  /** The middle of the stone, which only ever goes down. */
  y: number
  stretch: number
  /** How much of its width the card has. */
  spread: number
  /** How far the card reaches above the stone. */
  rise: number
  line: number
  note: number
  noteSpace: number
  pane: number
  /** What is beside his mouth at rest. */
  sides: number
}
const REST: Shape = { y: 0, stretch: 0, spread: 0, rise: 0, line: 1, note: 0, noteSpace: 0, pane: 0, sides: 0 }
const REACHED: Shape = { ...REST, stretch: 1, sides: 1 }

const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

/** The stone, the card with the words that comes out of it during a take, and what it has to say afterwards. */
export class Panel {
  readonly motion = new StoneMotion()
  private readonly canvas = find<HTMLCanvasElement>("stone")
  /** At rest, with the pebble that starts a take in the middle. */
  private readonly rest = find("rest")
  private readonly buttons = find("buttons")
  private readonly card = find("card")
  private readonly written = find("written")
  private readonly problem = find("problem")
  private readonly notice = find("notice")
  private readonly line = new WordLine(find("line"))
  private readonly pane = new WrittenText(find("pane"))
  private readonly colors: { edge: string; stone: string; onStone: string }
  /** The stone's colour while the pointer is on it. */
  private readonly lit: string

  private view: StoneView = { kind: "rest" }
  private size: StoneSize = "small"
  private free: Rect = { x: 0, y: 0, width: 0, height: 0 }
  private take = 0
  private now = REST
  private from = REST
  private to = REST
  /** The end of the card that is away from the stone. */
  private farEnd = 0
  private startedAt = 0
  private moving = false
  private eaten = false
  /** The pointer is on the stone at rest. */
  private reached = false
  /** Someone drags it, and the pointer isn't always on it then. */
  private held = false
  private reachTimer: ReturnType<typeof setTimeout> | undefined
  private sampling = false
  private sampleTimer: ReturnType<typeof setTimeout> | undefined
  private steppedAt = 0
  private frame = 0

  constructor(private readonly touchable: (shapes: Rect[]) => void) {
    const style = getComputedStyle(document.documentElement)
    const color = (name: string) => style.getPropertyValue(name)
    this.colors = { edge: color("--edge"), stone: color("--stone"), onStone: color("--on-stone") }
    this.lit = color("--stone-lit")
    for (const grip of [this.rest, this.buttons]) {
      grip.addEventListener("mouseenter", () => this.wake())
      grip.addEventListener("mouseleave", () => this.wake())
    }
    this.rest.addEventListener("mouseenter", () => this.reach(true, REACH_AFTER_MS))
    this.rest.addEventListener("mouseleave", () => this.reach(false, LEAVE_AFTER_MS))
    this.wake()
  }

  /** Something that isn't told here has changed, such as the microphone's level. */
  wake(): void {
    this.frame ||= requestAnimationFrame(this.step)
  }

  show({ view, size, showsWords, free }: StoneState): void {
    const was = this.view
    const wasSize = this.size
    Object.assign(this, { view, size, free })
    document.body.classList.toggle("wordless", !showsWords)
    for (const button of document.querySelectorAll<HTMLElement>(".size")) {
      button.ariaLabel = SIZE_LABELS[size]
      button.dataset.size = size
    }
    if (view.kind !== "rest") this.endSample()
    if (view.kind === "recording") this.record(view, wasSize)
    else if (view.kind === "rest" && this.reached && size !== wasSize) this.sample(wasSize)
    else if (was.kind === "recording") {
      this.eaten = view.kind === "waiting" && moves() && size !== "minimal"
      // The large card folds down to the line, which is what gets eaten.
      document.body.classList.remove("full")
    }
    this.motion.express(expressionOf(view, was, this.motion.eats))
    this.tell(view)
    this.rest.hidden = view.kind === "recording"
    this.buttons.hidden = view.kind !== "recording"
    this.aim()
  }

  /** While it is dragged it keeps its shape. */
  hold(held: boolean): void {
    this.held = held
    if (!held) this.reach(this.rest.matches(":hover"), LEAVE_AFTER_MS)
  }

  private reach(reached: boolean, afterMs: number): void {
    clearTimeout(this.reachTimer)
    this.reachTimer = setTimeout(() => {
      if (this.held) return
      this.reached = reached
      if (!reached) this.endSample()
      this.aim()
    }, afterMs)
  }

  /** The card for a moment, as it will be during a take. */
  private sample(wasSize: StoneSize): void {
    clearTimeout(this.sampleTimer)
    this.sampling = true
    this.record({ kind: "recording", take: -1, words: SAMPLE, problem: null }, wasSize)
    this.sampleTimer = setTimeout(() => {
      this.endSample()
      this.aim()
    }, SAMPLE_MS)
  }

  private endSample(): void {
    if (!this.sampling) return
    clearTimeout(this.sampleTimer)
    this.sampling = false
    document.body.classList.remove("full")
  }

  private record(view: Extract<StoneView, { kind: "recording" }>, wasSize: StoneSize): void {
    const { take, words, problem } = view
    this.eaten = false
    if (this.take !== take) {
      this.take = take
      this.line.show([])
      this.pane.clear()
    }
    const beside = this.size === "minimal"
    // It can't move between its two places.
    if (wasSize !== this.size && (beside || wasSize === "minimal")) this.now = { ...this.now, note: 0 }
    document.body.classList.toggle("full", this.size === "full")
    document.body.classList.toggle("troubled", problem !== null)
    this.card.hidden = false
    this.problem.hidden = problem === null
    // Every word that is heard comes through here, and the button may be under the pointer.
    if (problem && this.problem.textContent !== problem) this.problem.replaceChildren(problem, closeButton())
    const written = words.tidied?.text ?? words.settled
    this.line.show(lineWords(words), isRightToLeft(written + words.partial))
    this.pane.show(written)
  }

  private tell(view: StoneView): void {
    if (view.kind !== "notice") return this.notice.replaceChildren()
    this.notice.replaceChildren(view.text, closeButton())
    this.notice.classList.toggle("learned", view.learned)
    if (view.action) {
      const button = document.createElement("button")
      button.id = "action"
      button.textContent = view.action
      this.notice.append(button)
    }
    const { free } = this
    const { offsetWidth: width, offsetHeight: height } = this.notice
    const above = -STONE / 2 - NOTE_GAP - height
    this.notice.style.left = `${clamp(-width / 2, free.x, free.x + free.width - width)}px`
    this.notice.style.top = `${above >= free.y ? above : STONE / 2 + NOTE_GAP}px`
  }

  /** Sets out for the shape that fits what there is to show. */
  private aim(): void {
    const isReached = this.reached && this.view.kind === "rest"
    this.rest.classList.toggle("reached", isReached)
    const to = this.view.kind === "recording" || this.sampling ? this.open() : isReached ? REACHED : REST
    const same = (Object.keys(to) as (keyof Shape)[]).every((key) => to[key] === this.to[key])
    if (!same) {
      this.from = this.now
      this.to = to
      this.startedAt = performance.now()
      this.moving = true
    }
    this.touchable([...this.shapes(this.from), ...this.shapes(this.to)])
    this.wake()
  }

  /** The shape during a take, with everything in the card measured and put in its place. */
  private open(): Shape {
    const { free, size } = this
    const beside = size === "minimal"
    const troubled = !this.problem.hidden
    const onRight = free.x + free.width / 2 <= 0
    const spread = !beside || troubled
    const near = (onRight ? 1 : -1) * (LONG / 2)
    const width = Math.min(CARD, onRight ? near - free.x : free.x + free.width - near)
    document.body.classList.toggle("left", !onRight)
    this.motion.ahead = onRight ? -1 : 1
    this.farEnd = near + (onRight ? -width : width)

    const lineWidth = width - LONG - GAP - SIDE
    this.line.setWidth(lineWidth)
    this.problem.style.width = `${beside ? lineWidth : width - 2 * SIDE}px`
    const noteHeight = troubled ? this.problem.offsetHeight : 0
    const noteBottom = beside ? Math.max(NOTE_GAP, (STONE - noteHeight) / 2) : STONE
    this.problem.style.bottom = `${noteBottom}px`
    const noteSpace = troubled && !beside ? noteHeight + NOTE_GAP : 0

    let rise = beside ? Math.max(0, noteHeight + 2 * NOTE_GAP - STONE) : noteSpace
    if (size === "full") {
      this.pane.element.style.width = `${width}px`
      const room = Math.min(MOST_HEIGHT, free.height) - STONE - noteSpace
      const height = Math.min(room, Math.max(LEAST_RISE, this.pane.height))
      const taller = height > this.pane.element.clientHeight
      this.pane.element.style.height = `${height}px`
      this.pane.follow(!taller)
      rise += height
    }
    return {
      // Down, where there isn't enough room above it.
      y: Math.max(0, free.y + rise + STONE / 2),
      stretch: 1,
      spread: spread ? 1 : 0,
      rise,
      line: beside ? 0 : 1,
      note: troubled ? 1 : 0,
      noteSpace,
      pane: size === "full" ? 1 : 0,
      sides: this.sampling ? 1 : 0,
    }
  }

  private readonly step = (now: number): void => {
    this.frame = 0
    const ms = Math.min(100, now - this.steppedAt)
    this.steppedAt = now
    if (this.moving) this.move(Math.max(0, now - this.startedAt))
    const glides = this.line.step(ms)
    this.motion.stretch = this.now.stretch
    const lives = this.motion.step(now)
    this.draw()
    if (this.moving || glides || lives) this.wake()
  }

  private move(ms: number): void {
    const { from, to } = this
    const part = moves() ? Math.min(1, ms / MORPH_MS) : 1
    this.now = between(from, to, MORPH(part))
    const eating = this.eaten ? Math.min(1, ms / EAT_MS) : part
    if (this.eaten) this.now.spread = mix(from.spread, to.spread, SWALLOW(eating))
    this.moving = Math.min(part, eating) < 1
    if (!this.moving) this.arrived()
  }

  private arrived(): void {
    this.touchable(this.shapes(this.to))
    if (this.view.kind === "recording" || this.sampling) return
    this.card.hidden = true
    this.eaten = false
    if (this.view.kind === "waiting") this.motion.express("chewing")
  }

  private draw(): void {
    const { now, canvas } = this
    const ratio = devicePixelRatio
    const [width, height] = [LONG + 2 * PAD, STONE + 2 * PAD]
    if (canvas.width !== Math.ceil(width * ratio)) {
      Object.assign(canvas, { width: Math.ceil(width * ratio), height: Math.ceil(height * ratio) })
      Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` })
    }
    const context = canvas.getContext("2d")!
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, width, height)
    context.translate(width / 2, height / 2)
    const isPointedAt = this.rest.matches(":hover") || this.buttons.matches(":hover")
    this.motion.draw(context, isPointedAt ? { ...this.colors, stone: this.lit } : this.colors)
    canvas.style.transform = `translate(${-width / 2}px, ${now.y - height / 2}px)`
    for (const buttons of [this.rest, this.buttons]) {
      buttons.style.transform = `translate(${-LONG / 2}px, ${now.y - STONE / 2}px)`
    }
    this.rest.style.setProperty("--sides", `${clamp(2 * now.sides - 1, 0, 1)}`)
    this.buttons.style.opacity = `${clamp(2 * now.stretch - 1, 0, 1)}`
    if (!this.card.hidden) this.drawCard()
  }

  /** At the stone's end it lies just inside of the stone's outline, and at the other end it is round. */
  private drawCard(): void {
    const { now, card } = this
    const onRight = this.motion.ahead < 0
    // Behind the round stone, which has no flat side to lie against, it ends in the middle.
    const near = (onRight ? 1 : -1) * now.stretch * (LONG / 2)
    const far = mix(0, this.farEnd + (onRight ? RIM : -RIM), now.spread)
    // One that is drawn in gets low before it gets narrow.
    const rise = now.rise * now.spread
    const risen = clamp(rise / CORNER, 0, 1)
    const bend = mix(STONE / 2, BEND.side, now.stretch)
    const top = `${mix(bend, CORNER, risen)}px ${mix(BEND.top, CORNER, risen)}px`
    const bottom = `${bend}px ${BEND.bottom}px`
    const end = `${mix(STONE / 2, CORNER, risen)}px`
    Object.assign(card.style, {
      visibility: now.spread > 0 ? "visible" : "hidden",
      left: `${Math.min(near, far)}px`,
      width: `${Math.abs(far - near)}px`,
      top: `${now.y - STONE / 2 - rise}px`,
      height: `${STONE + rise}px`,
      borderTopLeftRadius: onRight ? end : top,
      borderTopRightRadius: onRight ? top : end,
      borderBottomLeftRadius: onRight ? end : bottom,
      borderBottomRightRadius: onRight ? bottom : end,
    })
    this.line.element.style.opacity = `${now.line}`
    this.problem.style.opacity = `${now.note}`
    this.written.style.opacity = `${now.pane}`
    this.written.style.height = `${Math.max(0, rise - now.noteSpace)}px`
  }

  /** What can be clicked in this shape. */
  private shapes({ y, stretch, spread, rise }: Shape): Rect[] {
    const width = stretch ? LONG : STONE
    const shapes = [{ x: -width / 2, y: y - STONE / 2, width, height: STONE }]
    if (spread) {
      const near = (this.motion.ahead < 0 ? 1 : -1) * (LONG / 2)
      const left = Math.min(near, this.farEnd)
      shapes.push({ x: left, y: y - STONE / 2 - rise, width: Math.abs(near - this.farEnd), height: STONE + rise })
    }
    if (this.notice.childNodes.length) {
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = this.notice
      shapes.push({ x: offsetLeft, y: offsetTop, width: offsetWidth, height: offsetHeight })
    }
    const [middleX, middleY] = [innerWidth / 2, innerHeight / 2]
    return shapes.map((shape) => ({ ...shape, x: shape.x + middleX, y: shape.y + middleY }))
  }
}

/** A click on what it closes does the same, but nobody would know. */
function closeButton(): HTMLElement {
  const button = document.createElement("button")
  button.className = "close"
  button.ariaLabel = "Close"
  button.append(document.querySelector("#cancel svg")!.cloneNode(true))
  return button
}

function expressionOf(view: StoneView, was: StoneView, eats: boolean) {
  if (view.kind === "recording") return "listening"
  if (view.kind === "waiting") return eats || was.kind === "recording" ? "eating" : "chewing"
  if (view.kind === "notice" && view.learned) return "learning"
  return view.kind === "done" ? "written" : "rest"
}

function between(from: Shape, to: Shape, part: number): Shape {
  const shape = { ...to }
  for (const key of Object.keys(to) as (keyof Shape)[]) shape[key] = mix(from[key], to[key], part)
  return shape
}

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value))

/** The y of a CSS cubic-bezier for its x. */
function bezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const at = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3
  return (x) => {
    let [low, high] = [0, 1]
    for (let i = 0; i < 20; i++) {
      const middle = (low + high) / 2
      if (at(middle, x1, x2) < x) low = middle
      else high = middle
    }
    return at(high, y1, y2)
  }
}
