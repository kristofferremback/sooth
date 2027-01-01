import {
  clamp,
  closing,
  commands,
  DOCK_COMMANDS,
  docked,
  dockOutline,
  mix,
  OneStone,
  seatOf,
  towards,
  type StonePlace,
} from "@sooth/client/one-stone"
import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react"
import { createPortal } from "react-dom"
import { chewing, follow, moves } from "./stone-motion"

const WIDE = matchMedia("(min-width: 760px)")
const onWide = (changed: () => void) => {
  WIDE.addEventListener("change", changed)
  return () => WIDE.removeEventListener("change", changed)
}
/** Whether there is room for the stone beside the rest. The styles ask the same. */
export const useWide = () => useSyncExternalStore(onWide, () => WIDE.matches)

type Place =
  /** It holds what is in `el`, and is as large as that. In the list it covers `row`, and beside the list it reaches for it. */
  | { kind: "held"; el: HTMLElement; row?: HTMLElement }
  /** It is as large as `el`, and holds nothing. */
  | { kind: "perch"; el: HTMLElement }
  | { kind: "dock"; el: HTMLElement; seat: number }
type Held = Place & { kind: "held" }

/** Room that a row made for the stone, under it. */
interface Gap {
  room: number
  full: number
  left: number
}

const LENGTHS: Record<string, number> = { M: 2, L: 2, C: 6, Z: 0 }
/** What the pebble's mouth is wide in its own units, which its chewing is measured in. */
const MOUTH = 46
/** Room above and below a stone that is beside the list. */
const EDGE = 10
/** The arm begins this far under the stone's shoulder, and has to end above its base. */
const SHOULDER = 26
const BASE = 80

function toPath(commands: string, points: number[], x: number, y: number): string {
  let at = 0
  let path = ""
  for (const command of commands) {
    path += command
    for (const end = at + LENGTHS[command]!; at < end; at += 2) {
      path += `${(points[at]! - x).toFixed(1)} ${(points[at + 1]! - y).toFixed(1)} `
    }
  }
  return path
}

/**
 * Where the one stone of the page is drawn. It asks the page every frame where it should be, because the rows move while
 * it does, and moves its two drawings between the layers: over everything on its way, and among the rest once it is there.
 */
class Stage {
  private readonly stone = new OneStone(docked(0, 0), WIDE.matches)
  private readonly holds: Held[] = []
  private readonly gaps = new Map<HTMLElement, Gap>()
  private readonly sizes = new ResizeObserver((entries) => {
    if (entries.some(({ target }) => target.classList.contains("held"))) this.changed()
    else if (this.stone.phase === "done") this.settle()
  })
  private root!: HTMLElement
  private over!: HTMLElement
  private body!: SVGSVGElement
  private mouth!: SVGSVGElement
  private place: Place | null = null
  /** Before that nobody has seen it, so it has nowhere to come from. */
  private placed = false
  private looks = false
  private frame = 0
  private before = 0
  /** Where in the window the top of the row stays that was pressed. */
  private hold: number | null = null
  /** Where the finger was. Null when it was a key. */
  private tapX: number | null = null
  private eaters = 0
  /** How much it chews, from 0 to 1. */
  private appetite = 0
  private ate = 0

  start(over: HTMLElement): () => void {
    this.over = over
    this.root = over.parentElement!
    ;[this.body, this.mouth] = over.querySelectorAll("svg") as unknown as [SVGSVGElement, SVGSVGElement]
    const stop = new AbortController()
    const { signal } = stop
    const options = { capture: true, passive: true, signal }
    document.addEventListener("pointerdown", ({ clientX }) => (this.tapX = clientX), options)
    document.addEventListener("keydown", () => (this.tapX = null), options)
    // A screen reader's press, like a key's, has no place.
    document.addEventListener("click", ({ detail }) => detail || (this.tapX = null), options)
    for (const type of ["wheel", "touchmove"]) document.addEventListener(type, () => (this.hold = null), options)
    document.addEventListener("scroll", () => this.scrolled(), options)
    // On its way it asks where to go anyway.
    const resized = () => {
      // The stone may have its place elsewhere now.
      if (this.stone.beside !== WIDE.matches) this.look()
      else if (this.stone.phase === "done") this.settle()
    }
    window.addEventListener("resize", resized, { signal })
    void document.fonts.ready.then(() => this.stone.phase === "done" && this.settle())
    return () => {
      stop.abort()
      this.sizes.disconnect()
      cancelAnimationFrame(this.frame)
    }
  }

  get byKey(): boolean {
    return this.tapX === null
  }

  /** The one that came last has the stone. */
  give(held: Held): () => void {
    held.el.style.opacity = "0"
    this.holds.push(held)
    const stop = this.watch(held.el)
    this.look()
    return () => {
      stop()
      this.holds.splice(this.holds.indexOf(held), 1)
      this.look()
    }
  }

  watch(element: HTMLElement): () => void {
    this.sizes.observe(element)
    return () => this.sizes.unobserve(element)
  }

  chew(): () => void {
    if (!this.eaters++) this.ate = performance.now()
    this.run()
    return () => {
      this.eaters--
      this.run()
    }
  }

  /** The page has changed. It only leaves once all of that is there. */
  look = (): void => {
    if (this.looks) return
    this.looks = true
    queueMicrotask(() => {
      this.looks = false
      this.leave()
    })
  }

  /** What it holds has another size, or its mouth another place. */
  changed = (): void => {
    // It may hold something else already, which it is about to go to.
    if (!this.place?.el.isConnected || this.stone.phase !== "done") return
    if (!moves()) return this.settle()
    this.stone.phase = "in"
    this.run()
  }

  private find(): Place | null {
    const held = this.holds.at(-1)
    if (held) return held
    const perch = [...this.root.querySelectorAll<HTMLElement>(".perch")].findLast((perch) => perch.offsetWidth)
    if (perch) return { kind: "perch", el: perch }
    const nav = this.root.querySelector<HTMLElement>("nav:has(> .dock)")
    if (!nav || WIDE.matches) return null
    return { kind: "dock", el: nav, seat: this.seat(nav) }
  }

  private leave(): void {
    const [from, to] = [this.place, this.find()]
    if (!to) {
      // It stays where it was until there is a place for it.
      this.place = null
      this.stone.phase = "done"
      this.layer(this.over)
      return this.placed ? this.draw() : undefined
    }
    if (from?.el === to.el && (to.kind !== "dock" || (from as typeof to).seat === to.seat)) {
      // What it holds may have moved between the list and the place beside it.
      if (this.stone.phase === "done" || this.stone.beside !== WIDE.matches) this.settle()
      return
    }
    this.place = to
    for (const held of this.holds) held.el.style.visibility = held === to ? "" : "hidden"
    this.root.toggleAttribute("data-away", to.kind !== "dock")
    this.hold = null
    const row = this.covered
    if (row) {
      this.hold = row.getBoundingClientRect().top
      this.open(row)
    }
    if (!this.placed || !moves() || this.stone.beside !== WIDE.matches) return this.settle()
    this.stone.leave(this.goal, {
      tapX: this.tapX ?? innerWidth / 2,
      middle: innerWidth / 2,
      rolls: !this.stone.beside,
      toRow: Boolean(row),
      fromDock: from?.kind === "dock",
    })
    this.run()
  }

  private open(row: HTMLElement): void {
    const entry = row.parentElement!
    if (!this.gaps.has(entry)) this.gaps.set(entry, { room: 0, full: this.place!.el.offsetHeight, left: 1 })
  }

  /** The row that the stone lies on, when it is in the list. */
  private get covered(): HTMLElement | undefined {
    return !WIDE.matches && this.place?.kind === "held" ? this.place.row : undefined
  }

  private goal = (): StonePlace => {
    const { stone } = this
    const place = this.place!
    const nav = this.root.querySelector<HTMLElement>("nav:has(> .dock)")
    const seat = nav && !stone.beside ? this.seat(nav) : 0
    if (place.kind === "dock") return docked(seat, place.el.getBoundingClientRect().top)
    const box = place.el.getBoundingClientRect()
    const { width: w, height: h } = box
    const goal: StonePlace = {
      cx: box.left + w / 2,
      cy: box.top + h / 2,
      w,
      h,
      arm: 0,
      mouthX: 0,
      mouthY: h * 0.17,
      mouthWidth: w * 0.38,
      smile: 1,
      egg: place.kind === "perch" ? 1 : 0,
      seat,
    }
    if (place.kind === "perch") return goal
    const mouth = place.el.querySelector(".mouth-place.on") ?? place.el.querySelector(".mouth-place")
    if (mouth) {
      const spot = mouth.getBoundingClientRect()
      goal.mouthX = spot.left + spot.width / 2 - goal.cx
      goal.mouthY = clamp(spot.top + spot.height / 2 - goal.cy, 20 - h / 2, h / 2 - 14)
      goal.mouthWidth = spot.width
    }
    if (!place.row) return goal
    const row = place.row.getBoundingClientRect()
    if (!stone.beside) {
      if (stone.phase !== "go") return goal
      const { total } = stone
      const middle = row.top + row.height / 2
      return towards({ middle, h, seat, total }, { tapX: this.tapX ?? innerWidth / 2, width: innerWidth })
    }
    const column = place.el.offsetParent!.getBoundingClientRect()
    const top = clamp(row.bottom - column.top + BASE - h, EDGE, column.height - h - EDGE)
    place.el.style.top = `${top}px`
    const room = Math.min(row.top - column.top - SHOULDER, column.bottom - row.bottom - SHOULDER)
    return {
      ...goal,
      cy: column.top + top + h / 2,
      arm: clamp(room / 28, 0, 1),
      armX: row.left,
      armY: row.top + row.height / 2,
      armHeight: row.height,
    }
  }

  private seat(nav: HTMLElement): number {
    const tabs = [...nav.querySelectorAll(".tab")]
    return seatOf(
      tabs.findIndex((tab) => tab.matches(".here")),
      tabs.length,
      innerWidth,
    )
  }

  private run(): void {
    if (this.frame || !this.place) return
    this.before = performance.now()
    this.frame = requestAnimationFrame(this.step)
  }

  private step = (now: number): void => {
    this.frame = 0
    const seconds = clamp((now - this.before) / 1000, 0.001, 0.032)
    this.before = now
    this.appetite += ((this.eaters ? 1 : 0) - this.appetite) * (moves() ? follow(seconds * 1000, 120) : 1)
    const { stone } = this
    if (stone.phase !== "done") {
      this.makeWay(seconds)
      const goesOn = stone.step(seconds, this.goal)
      const closes = [...this.gaps.keys()].some((entry) => entry !== this.covered?.parentElement)
      if (!goesOn && !closes) this.settle()
    }
    this.draw()
    if (stone.phase !== "done" || (moves() && (this.eaters || this.appetite > 0.01))) this.run()
  }

  /** Where it should be, at once. */
  private settle(): void {
    const { stone, covered } = this
    if (!this.place) return
    this.placed = true
    stone.beside = WIDE.matches
    stone.phase = "done"
    if (covered) {
      // Beside the list it was at a height of its own.
      this.place.el.style.top = ""
      this.open(covered)
    }
    for (const [entry, gap] of this.gaps) {
      if (covered && entry === covered.parentElement) {
        gap.full = this.place.el.offsetHeight
        gap.room = gap.full - covered.offsetHeight
        entry.style.paddingBottom = `${gap.room}px`
      } else {
        entry.style.paddingBottom = ""
        this.gaps.delete(entry)
      }
    }
    this.keepRow(1)
    this.hold = null
    stone.rest(this.goal())
    this.draw()
    if (this.eaters && moves()) this.run()
  }

  /** What it lies among has taken it along. */
  private scrolled(): void {
    if (!this.place || this.stone.phase !== "done") return
    this.stone.rest(this.goal())
    if (this.stone.beside) this.draw()
  }

  /** The rows make way for the stone, and close again behind it. */
  private makeWay(seconds: number): void {
    const { stone, covered } = this
    for (const [entry, gap] of this.gaps) {
      if (entry === covered?.parentElement) continue
      gap.left = closing(gap, stone.at.h, seconds)
      entry.style.paddingBottom = gap.left ? `${gap.room * gap.left}px` : ""
      if (!gap.left) this.gaps.delete(entry)
    }
    if (!covered) return
    const entry = covered.parentElement!
    const gap = this.gaps.get(entry)
    if (gap && stone.phase === "in") {
      const { top, height } = covered.getBoundingClientRect()
      gap.full = this.place!.el.offsetHeight
      gap.left = 1
      gap.room = Math.max(0, Math.min(gap.full, stone.at.cy + stone.at.h / 2 - top) - height)
      entry.style.paddingBottom = `${gap.room}px`
    }
    this.keepRow(0.16)
  }

  /** Another one that closes above the row would move it away from the finger. It only moves so that all of it can be seen. */
  private keepRow(part: number): void {
    const { covered } = this
    if (this.hold === null || !covered) return
    const list = covered.closest(".list")!
    const { top, bottom } = list.getBoundingClientRect()
    const lowest = bottom - parseFloat(getComputedStyle(list).scrollPaddingBottom) - this.place!.el.offsetHeight
    this.hold = mix(this.hold, clamp(this.hold, top + 12, lowest), part)
    const off = covered.getBoundingClientRect().top - this.hold
    if (Math.abs(off) <= 0.5) return
    list.scrollTop += off
    // Where the list ends, it can't.
    const now = covered.getBoundingClientRect().top
    if (Math.abs(now - this.hold) > 1) this.hold = now
  }

  private findLayer(): HTMLElement {
    const { stone, body } = this
    const { place, over, root } = this
    if (!place) return over
    // What uncovers the text would cut into the stone as well if that were in it.
    const there = place.kind === "held" ? place.el.parentElement! : place.el
    if (stone.beside) return stone.phase !== "done" || (place.kind === "held" && place.row) ? root : there
    // From one place in the dock to another it stays behind the icons.
    if (stone.phase === "go" && !(place.kind === "dock" && body.parentNode === place.el)) return over
    return this.covered?.closest<HTMLElement>(".list") ?? there
  }

  private layer(parent: HTMLElement): void {
    if (this.body.parentNode === parent) return
    const dock = parent.querySelector(":scope > .dock")
    if (dock) dock.after(this.body)
    else parent.prepend(this.body)
    parent.append(this.mouth)
  }

  private draw(): void {
    const { stone, body, mouth } = this
    this.layer(this.findLayer())
    const { left, top } = body.getBoundingClientRect()
    const shape = this.appetite > 0.01 ? this.eat() : stone.draw()
    body.firstElementChild!.setAttribute("d", toPath(commands(stone.beside), shape.body, left, top))
    const [ax, ay, bx, by, cx, cy] = shape.mouth.map((value, i) => (value - (i % 2 ? top : left)).toFixed(1))
    const lips = mouth.firstElementChild!
    lips.setAttribute("d", `M${ax} ${ay}Q${bx} ${by} ${cx} ${cy}`)
    lips.setAttribute("stroke-width", shape.lips.toFixed(1))
    for (const drawing of [body, mouth]) drawing.style.visibility = "visible"
    if (!stone.beside) {
      const dock = this.root.querySelector("nav > .dock > path")
      dock?.setAttribute("d", toPath(DOCK_COMMANDS, dockOutline(stone.at.seat, innerWidth - 80), 0, 0))
    }
    this.uncover()
  }

  /** The stone's edge uncovers what it holds, and nothing else does. */
  private uncover(): void {
    const { stone, place } = this
    if (place?.kind !== "held") return
    const { style } = place.el
    if (stone.phase === "done") {
      style.opacity = style.clipPath = ""
      return
    }
    const box = place.el.getBoundingClientRect()
    const { cx, cy, w, h } = stone.at
    const grown = Math.min(w / box.width, h / box.height)
    style.opacity = stone.phase === "go" ? "0" : String(clamp((grown - 0.68) * 5, 0, 1))
    const inset = (px: number) => `${Math.max(0, px + 8).toFixed(1)}px`
    const top = inset(cy - h / 2 - box.top)
    const right = inset(box.right - cx - w / 2)
    const bottom = inset(box.bottom - cy - h / 2)
    const left = inset(cx - w / 2 - box.left)
    style.clipPath = `inset(${top} ${right} ${bottom} ${left} round ${clamp((1 - grown) * 220, 0, 60).toFixed(1)}px)`
  }

  /** Its drawing while it chews: the jaw goes round, and it leans and stretches with that from its base. */
  private eat() {
    const { appetite, stone } = this
    const { jaw, side, gulp } = moves() ? chewing(performance.now() - this.ate) : { jaw: 0, side: 0, gulp: 0 }
    const { at } = stone
    const unit = at.mouthWidth / MOUTH
    const ends = at.mouthY - at.mouthWidth * 0.15 * at.smile
    const half = 15 - 2 * jaw
    const curve = mix(6.5 * jaw, 4, gulp)
    const lower = 1 - 3 * jaw - 5 * gulp
    const posed = stone.copy()
    const width = 2 * half * unit
    // Of the curve's height, half is above where its control point is.
    const smile = (2 * curve * unit) / (1.6 * 0.3 * width)
    const mouthY = ends + lower * unit + width * 0.15 * smile
    posed.at = {
      ...at,
      mouthX: at.mouthX + 6 * side * unit * appetite,
      mouthY: mix(at.mouthY, mouthY, appetite),
      mouthWidth: mix(at.mouthWidth, width, appetite),
      smile: mix(at.smile, smile, appetite),
    }
    const { lips } = stone.draw()
    const { body, mouth } = posed.draw()
    // A large one hardly does.
    const much = appetite * Math.min(1, 100 / at.w)
    const lean = ((2.5 * Math.PI) / 180) * side * much
    const tall = 1 + (0.055 * jaw - 0.03 + 0.075 * gulp) * much
    const base = at.cy + at.h / 2
    const [sin, cos] = [Math.sin(lean), Math.cos(lean)]
    for (const points of [body, mouth]) {
      for (let i = 0; i < points.length; i += 2) {
        const x = (points[i]! - at.cx) * (2 - tall)
        const y = (points[i + 1]! - base) * tall
        points[i] = at.cx + x * cos - y * sin
        points[i + 1] = base + x * sin + y * cos
      }
    }
    return { body, mouth, lips }
  }
}

const StageContext = createContext<Stage>(null!)

/** The page with its one stone. `at` is what the page is about: it goes to its place there when that changes. */
export function WithStone({ className, at, children }: { className: string; at: string; children: ReactNode }) {
  const [stage] = useState(() => new Stage())
  const over = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => stage.start(over.current!), [])
  useLayoutEffect(() => stage.look(), [className, at])
  return (
    <StageContext value={stage}>
      <div className={className}>
        {children}
        <div ref={over} className="over" aria-hidden="true">
          <svg className="drawing">
            <path className="stone" />
          </svg>
          <svg className="drawing">
            <path className="mouth" />
          </svg>
        </div>
      </div>
    </StageContext>
  )
}

/** Where the stone is when it holds nothing, unless it is in the dock. Of several it takes the last. */
export function Perch() {
  const stage = use(StageContext)
  useLayoutEffect(() => {
    stage.look()
    return stage.look
  }, [])
  return <span className="perch" aria-hidden="true" />
}

/** The stone chews while this is there and `active`. */
export function useChewing(active: boolean) {
  const stage = use(StageContext)
  useLayoutEffect(() => (active ? stage.chew() : undefined), [active])
}

/** Tells the stone about what changes around it by itself. */
export function useWatched(...elements: RefObject<HTMLElement | null>[]) {
  const stage = use(StageContext)
  useLayoutEffect(() => {
    const stops = elements.map(({ current }) => stage.watch(current!))
    return () => stops.forEach((stop) => stop())
  }, [])
}

/** What the stone holds, where it is on the page. */
export function Held({ className = "", children }: { className?: string; children: ReactNode }) {
  const stage = use(StageContext)
  const el = useRef<HTMLElement>(null)
  useLayoutEffect(() => stage.give({ kind: "held", el: el.current! }), [])
  return (
    <div className={`holder ${className}`}>
      <section ref={el} className="held" tabIndex={-1}>
        {children}
      </section>
    </div>
  )
}

/** An element that can be elsewhere on the page than what React puts in it, and keeps that when it moves. */
function useHost(find: () => Element, moved: unknown) {
  const [host] = useState(() => document.createElement("div"))
  useLayoutEffect(() => {
    const focused = document.activeElement
    find().append(host)
    if (host.contains(focused)) (focused as HTMLElement).focus({ preventScroll: true })
  }, [moved])
  useLayoutEffect(() => () => host.remove(), [])
  return host
}

const column = () => document.querySelector("main > .column")!

/** Beside the list, also when that is scrolled. */
export function BesideList({ children }: { children: ReactNode }) {
  return createPortal(children, useHost(column, null))
}

/** What the stone holds of a row: beside the list, or in it where the row is. */
export function HeldRow(props: {
  row: RefObject<HTMLElement | null>
  label: string
  close?: () => void
  /** A tap on what can't be pressed closes it. */
  tapCloses?: boolean
  /** Whoever opened it with a key goes on in it. */
  takesFocus?: boolean
  className?: string
  children: ReactNode
}) {
  const { row, label, close, tapCloses = false, takesFocus = true, className = "", children } = props
  const stage = use(StageContext)
  const wide = useWide()
  const el = useRef<HTMLElement>(null)
  const host = useHost(() => (wide ? column() : row.current!.parentElement!), wide)
  useLayoutEffect(() => stage.look(), [wide])
  useLayoutEffect(() => {
    if (takesFocus && stage.byKey && document.activeElement === row.current) el.current!.focus({ preventScroll: true })
    return stage.give({ kind: "held", el: el.current!, row: row.current! })
  }, [])
  const tapped = (target: Element) => {
    if (wide || target.closest("button, a, input, textarea, label")) return
    if (getSelection()?.isCollapsed !== false) close?.()
  }
  return createPortal(
    <section
      ref={el}
      className={`held of-row ${className}`}
      tabIndex={-1}
      aria-label={label}
      onClick={tapCloses ? (event) => tapped(event.target as Element) : undefined}
    >
      {children}
    </section>,
    host,
  )
}

/** Where the stone has its mouth. Of several it takes the one that is `on`. As a button it closes what the stone holds. */
export function MouthPlace({ on = false, close }: { on?: boolean; close?: () => void }) {
  const { changed } = use(StageContext)
  useLayoutEffect(() => changed(), [on])
  const className = on ? "mouth-place on" : "mouth-place"
  if (!close) return <span className={className} />
  return <button type="button" className={className} aria-label="Close" onClick={close} />
}
