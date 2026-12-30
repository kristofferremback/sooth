import { clamp } from "@sooth/client/one-stone"
import { fly, shiftAt, STEP_MS, type Box, type Flight, type Gap, type Moment, type Place } from "./flight"

/** A native view. */
export interface Element {
  getBoundingClientRect(): Box
}

/** Where the stone could be. It is in the one that comes last, and `dock` and `rest` only count when nothing is open. */
export interface Host {
  id: string
  kind: Place["kind"]
  element: Element
  order: number
  /** What it holds, when that is beside the list. */
  content: Element | null
  chews: boolean
  /** For the dock. */
  seat: number
  right: number
}

interface Row {
  element: Element
  order: number
}

interface List {
  header: Element
  footer: Element
  view: Element
}

export const nameOf = ({ kind, id }: Pick<Host, "kind" | "id">) => (kind === "row" ? `row ${id}` : kind)
const boxOf = (element: Element): Box => element.getBoundingClientRect()
const moved = (box: Box, x: number, y: number): Box => ({
  x: box.x + x,
  y: box.y + y,
  width: box.width,
  height: box.height,
})

/**
 * Knows where the stone is, also halfway, and where everything is that it moves past. What is on the screen tells it
 * when that changes, from layout effects, so that the first moment of a flight is on the screen together with the change.
 */
export class Director {
  private stage: Element | null = null
  /** Always the same one: React lets go of the stage whenever it gets another. */
  readonly stageRef = (element: Element | null) => void (this.stage = element)
  readonly hosts = new Set<Host>()
  readonly rows = new Map<string, Row>()
  readonly spots = new Set<Element>()
  list: List | null = null
  /** What someone waits for, while the stone has nothing else to do. */
  readonly awaited = new Set<object>()
  tapX = 0
  still = false
  changed = () => {}
  private pressed: { id: string; from: number; at: number } | null = null
  private flights = 0
  /** The last flight, and what it was measured from. */
  private last: { flight: Flight; host: Host; seat: number; place: Place; list: List | null; width: number } | null =
    null
  /** Where it was in the window when its host went away. */
  private left: { host: Host; box: Box } | null = null

  constructor(private readonly getMoment: (flight: number) => number) {}

  get host(): Host | null {
    const hosts = [...this.hosts]
    return hosts.findLast(({ kind }) => kind === "row" || kind === "beside") ?? hosts.at(-1) ?? null
  }

  get isAway(): boolean {
    return !!this.host && this.host.kind !== "dock"
  }

  get expression(): string {
    const { host, awaited } = this
    const idles = host?.kind === "dock" || host?.kind === "rest"
    return host?.chews || (idles && awaited.size) ? "chewing" : "rest"
  }

  private get moment(): number {
    return Math.min(Math.round(this.getMoment(this.flights)), this.last!.flight.moments.length - 1)
  }

  private shift(order: number): number {
    return this.last?.flight.moments.length ? shiftAt(this.last.flight, this.moment, order) : 0
  }

  private measure(element: Element): Box {
    const { x, y } = boxOf(this.stage!)
    return moved(boxOf(element), -x, -y)
  }

  /** It stays under the finger. */
  press(id: string) {
    const row = this.rows.get(id)
    if (row) this.pressed = { id, from: this.measure(row.element).y + this.shift(row.order), at: Date.now() }
  }

  enter(host: Host) {
    this.hosts.add(host)
    this.changed()
  }

  leave(host: Host) {
    if (this.last?.host === host && this.stage) this.left = { host, box: this.measure(host.element) }
    this.hosts.delete(host)
    this.changed()
  }

  /** Something in the stone may have another size. */
  check() {
    const { last, host } = this
    if (!last || !host || last.host !== host) return
    const place = this.place(host)
    const same = (a: Box | null, b: Box | null) =>
      a === b || (!!a && !!b && Math.abs(a.height - b.height) + Math.abs(a.width - b.width) < 0.5)
    const from = (box: Box, place: Place) => ({ x: box.x - place.box.x, y: box.y - place.box.y })
    const [was, now] = [last.place, place]
    if (!("mouth" in was && "mouth" in now)) return
    const [a, b] = [was.mouth && from(was.mouth, was), now.mouth && from(now.mouth, now)]
    const stays = a && b ? Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 0.5 : a === b
    const content = was.kind !== "beside" || now.kind !== "beside" || same(was.content, now.content)
    if (!stays || !content || !same(was.box, now.box) || !same(was.mouth, now.mouth)) this.changed()
  }

  private place(host: Host): Place {
    const { kind, id } = host
    const box = this.measure(host.element)
    if (kind === "dock" || kind === "rest") return { kind, box }
    const spot = [...this.spots].findLast((spot) => boxOf(spot).height > 0)
    const mouth = spot ? this.measure(spot) : null
    const row = this.rows.get(id)
    if (kind === "row")
      return { kind, box, order: host.order, closed: row ? this.measure(row.element).height : box.height, mouth }
    const content = this.measure(host.content!)
    const up = box.y - content.y
    return {
      kind,
      box,
      content: moved(content, 0, up),
      row: row ? this.measure(row.element) : null,
      mouth: mouth && moved(mouth, 0, up),
      shown: this.list ? this.measure(this.list.view) : box,
    }
  }

  /** Where the stone was in this moment, in the window as it is now. */
  private from(): Moment | null {
    const { last, left } = this
    if (!last) return null
    const moment = last.flight.moments[this.moment]!
    const now = left?.host === last.host ? left.box : this.measure(last.host.element)
    const stone = moment.stone.copy()
    stone.at = { ...stone.at, cx: stone.at.cx + now.x - last.place.box.x, cy: stone.at.cy + now.y - last.place.box.y }
    return { ...moment, stone }
  }

  /** Null when there is nowhere to be. */
  next(top: number, bottom: number) {
    const { host, last, list, stage } = this
    if (!stage || !host) return null
    const { width } = boxOf(stage)
    // Only what the press itself changed.
    if (this.pressed && Date.now() - this.pressed.at > 1_000) this.pressed = null
    let place = this.place(host)
    if (!width || !place.box.height) return null
    const dock = [...this.hosts].find(({ kind }) => kind === "dock")
    const beside = place.kind === "beside" || place.kind === "rest"
    const wasBeside = last?.place.kind === "beside" || last?.place.kind === "rest"
    const was = this.still || last?.width !== width || beside !== wasBeside ? null : this.from()
    const moves = last?.host !== host

    let gaps: Gap[] = []
    let anchor: { order: number; from: number; to: number } | null = null
    let scrollTo = -1
    if (list) {
      if (was && last!.list === list) {
        gaps = was.gaps.map((gap) => ({ ...gap, after: this.rows.get(gap.id)?.order ?? gap.after }))
        if (moves && last!.place.kind === "row") {
          const { order, closed, box } = last!.place
          const row = this.rows.get(last!.host.id)
          const room = row ? was.room : was.room + closed
          gaps.push({
            id: last!.host.id,
            after: row?.order ?? order - 1,
            room,
            full: box.height,
            left: 1,
          })
          was.room = 0
        }
        const own = place.kind === "row" && gaps.find(({ id }) => id === host.id)
        if (own) {
          gaps = gaps.filter((gap) => gap !== own)
          was.room = own.room * own.left
        }
      }
      const [view, header, footer] = [this.measure(list.view), this.measure(list.header), this.measure(list.footer)]
      const scrolled = view.y - header.y
      const furthest = Math.max(0, footer.y + footer.height - header.y - view.height)
      const opens = place.kind === "row"
      const id = this.pressed?.id ?? (opens ? host.id : last?.host.id)
      const row = id === undefined ? undefined : this.rows.get(id)
      const now = row ? this.measure(row.element).y : header.y
      const order = row?.order ?? BEFORE_ALL
      const gone = this.left?.host.kind === "row" && this.left.host.id === id ? this.left : null
      const before = this.pressed?.from ?? (row && gone ? gone.box.y + this.shift(gone.host.order) : null)
      const from = before ?? now + (last?.list === list ? this.shift(order) : 0)
      // Only a press takes someone elsewhere in the list: anything else may happen while they read on.
      let want = before ?? now
      if (this.pressed && opens) {
        want = clamp(from, view.y + top, view.y + view.height - bottom - place.box.height)
      }
      const goes = Math.max(0, Math.min(furthest, scrolled + now - want))
      if (Math.abs(goes - scrolled) > 0.5) scrollTo = goes
      anchor = { order, from, to: now - goes + scrolled }
      const up = scrolled - goes
      if (place.kind === "row") {
        place = { ...place, box: moved(place.box, 0, up), mouth: place.mouth && moved(place.mouth, 0, up) }
      } else if (place.kind === "beside" && place.row) place = { ...place, row: moved(place.row, 0, up) }
    }

    const seat = dock?.seat ?? 0
    const slides = place.kind === "dock" && last?.seat !== seat
    const flight = fly(
      { width, place, seat, dock: dock?.right ?? null, tapX: this.tapX, anchor, gaps },
      was,
      moves || slides ? { rolls: !beside, toRow: place.kind === "row", fromDock: last?.place.kind === "dock" } : null,
    )
    this.last = { flight, host, seat, place, list, width }
    this.left = this.pressed = null
    this.flights++
    const { lands, bands, body, dock: dockPath, numbers, down } = flight
    const native = { id: this.flights, stepMs: STEP_MS, place: nameOf(host), under: beside, lands, scrollTo }
    return { flight: { ...native, bands, body, dock: dockPath, numbers }, down }
  }
}

/** The orders of what is above and under the rows. */
export const BEFORE_ALL = -1
export const AFTER_ALL = 1_000_000
