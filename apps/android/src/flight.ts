import {
  clamp,
  closing,
  commands,
  DOCK_COMMANDS,
  docked,
  dockOutline,
  mix,
  OneStone,
  towards,
  type StonePlace,
} from "@sooth/client/one-stone"

/**
 * All that moves when the stone goes somewhere, worked out before it leaves. The phone then only has to draw it, however
 * busy JavaScript is. Everything is measured from the top left of the stage.
 */

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** Where the stone belongs now. */
export type Place =
  | { kind: "dock"; box: Box }
  | { kind: "rest"; box: Box }
  /** In the list, over the row that was tapped. `closed` is how high that is. */
  | { kind: "row"; box: Box; order: number; closed: number; mouth: Box | null }
  /** Next to the list. `content` is what it holds, as if that began at the top of `box`. */
  | { kind: "beside"; box: Box; content: Box; row: Box | null; mouth: Box | null; shown: Box }

/** Room under a row that the stone has left. */
export interface Gap {
  id: string
  /** The rows after this one are moved by it. */
  after: number
  room: number
  full: number
  left: number
}

export interface Scene {
  width: number
  place: Place
  /** From the left of the dock. */
  seat: number
  /** The right edge of the dock from its left, or null when there is none. */
  dock: number | null
  tapX: number
  /** The row that stays where it was, and where it ends up. */
  anchor: { order: number; from: number; to: number } | null
  gaps: Gap[]
}

/** One moment of it, to go on from. */
export interface Moment {
  stone: OneStone
  gaps: Gap[]
  /** The room that its own row has made. */
  room: number
  offset: number
}

export interface Flight {
  moments: Moment[]
  /** From this one on the stone is drawn where it belongs, and before that over everything. */
  lands: number
  bands: number[]
  body: string
  dock: string
  /** How many numbers a moment has. */
  stride: number
  /** How far down what it holds is, when that is beside the list. */
  down: number
  /** For each moment: `lips`, `opacity`, the mouth, one shift for each band and one more, the body, the dock. */
  numbers: number[]
}

export const STEP_MS = 8
export const BEFORE_SHIFTS = 8
const SECONDS = STEP_MS / 1_000
const LONGEST = 1_600 / STEP_MS
/** What the stone holds is this far from its edges. */
export const INSIDE = { x: 32, top: 40, foot: 12, bottom: 34 }
export const BESIDE = { top: 52, bottom: 18, edge: 12 }
export const sideOf = (width: number) => Math.max(40, width * 0.105)
const FLARE = 18

const middleOf = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

/** How far down what it holds is, when it is beside the list. */
function besideTop({ box, content, row }: Place & { kind: "beside" }): { top: number; h: number } {
  const h = Math.max(
    box.height * 0.44,
    Math.min(box.height - 2 * BESIDE.edge, content.height + BESIDE.top + BESIDE.bottom),
  )
  const low = Math.max(10, box.height - h - 10)
  // The arm begins under its shoulder, also for the first row.
  const high = row ? clamp(row.y - box.y - FLARE - 26, 0, 10) : 10
  const top = row ? clamp(row.y + row.height + FLARE + 62 - h - box.y, high, low) : (box.height - h) / 2
  return { top: box.y + top, h }
}

/** Where it should be, when the rows have been moved by `shift` and it goes there `total` far. */
function goal(scene: Scene, shift: number, stone: OneStone): StonePlace {
  const { place, seat, width, tapX } = scene
  const { box } = place
  const still = { arm: 0, smile: 1, seat, mouthX: 0 }
  if (place.kind === "dock") {
    const sits = docked(seat, box.y)
    return { ...sits, cx: box.x + sits.cx }
  }
  if (place.kind === "rest") {
    const { x, y } = middleOf(box)
    return { ...still, cx: x, cy: y, w: 122, h: 130, mouthY: 22, mouthWidth: 46 }
  }
  if (place.kind === "row") {
    const y = box.y + shift
    if (stone.phase === "go") {
      const row = { middle: y + place.closed / 2, h: box.height, seat, total: stone.total }
      return towards(row, { tapX, width })
    }
    const [cx, cy] = [box.x + box.width / 2, y + box.height / 2]
    const mouth = place.mouth && middleOf(place.mouth)
    return {
      ...still,
      cx,
      cy,
      w: box.width,
      h: box.height,
      mouthX: mouth ? mouth.x - cx : 0,
      mouthY: mouth ? mouth.y + shift - cy : box.height / 2 - 34,
      mouthWidth: place.mouth?.width ?? 52,
    }
  }
  const { top, h } = besideTop(place)
  const { row, shown } = place
  const [cx, cy] = [box.x + box.width / 2, top + h / 2]
  const mouth = place.mouth && middleOf(place.mouth)
  const arm = row && {
    arm: clamp(Math.min((row.y - shown.y + 2) / 28, (shown.y + shown.height + 2 - row.y - row.height) / 28), 0, 1),
    armX: row.x,
    armY: row.y + row.height / 2,
    armHeight: row.height,
  }
  return {
    ...still,
    ...arm,
    cx,
    cy,
    w: box.width,
    h,
    mouthX: mouth ? mouth.x - cx : 0,
    mouthY: mouth ? mouth.y - box.y + top + BESIDE.top - cy : h / 2 - 34,
    mouthWidth: place.mouth?.width ?? 90,
  }
}

/** What moves a row: the rooms above it, and all of the list. */
const shiftOf = (order: number, bands: number[], shifts: number[]) => {
  const band = bands.findIndex((after) => order <= after)
  return shifts[band === -1 ? bands.length : band]!
}

/** From `was`, or at once when that is null or nothing should move. */
export function fly(
  scene: Scene,
  was: Moment | null,
  leaves: { rolls: boolean; toRow: boolean; fromDock: boolean } | null,
): Flight {
  const { place, anchor, tapX, width } = scene
  const beside = place.kind === "beside" || place.kind === "rest"
  const own = place.kind === "row" ? place : null
  const bands = [...new Set([...scene.gaps.map(({ after }) => after), ...(own ? [own.order] : [])])].sort(
    (a, b) => a - b,
  )
  let gaps = scene.gaps
  let room = was?.room ?? 0
  let from = anchor?.from ?? 0
  /** Of the rows between two bands: how far they are from where they end up. */
  const shifts = () => {
    const rooms = [...bands, Infinity].map((band) => {
      let shift = 0
      for (const gap of gaps) if (gap.after < band) shift += gap.room * gap.left
      if (own && own.order < band) shift += room - (own.box.height - own.closed)
      return shift
    })
    const offset = anchor ? from - anchor.to - shiftOf(anchor.order, bands, rooms) : 0
    return { offset, all: rooms.map((shift) => shift + offset) }
  }

  const start = goal(scene, 0, new OneStone({} as StonePlace))
  const stone = was ? was.stone.copy() : new OneStone(start, beside)
  stone.beside = beside
  const flight: Flight = {
    moments: [],
    lands: 0,
    bands,
    body: commands(beside),
    dock: scene.dock === null ? "" : DOCK_COMMANDS,
    down: place.kind === "beside" ? besideTop(place).top - place.box.y + BESIDE.top : 0,
    stride: 0,
    numbers: [],
  }
  const record = (all: number[], offset: number) => {
    const shift = own ? shiftOf(own.order, bands, all) : 0
    const { body, mouth, lips } = stone.draw()
    const { x, y } = place.box
    const local = (points: number[]) => points.map((value, i) => (i % 2 ? value - y - shift : value - x))
    const end = place.kind === "row" ? place.box.height : place.kind === "beside" ? besideTop(place).h : 1
    const grown = Math.min(stone.at.w / place.box.width, stone.at.h / end)
    const holds = place.kind === "row" || place.kind === "beside"
    const opacity = holds && stone.phase !== "go" ? (stone.phase === "done" ? 1 : clamp((grown - 0.68) * 5, 0, 1)) : 0
    flight.numbers.push(lips, opacity, ...local(mouth), ...all, ...local(body))
    if (scene.dock !== null) flight.numbers.push(...dockOutline(stone.at.seat, scene.dock))
    if (stone.phase === "go") flight.lands = flight.moments.length + 1
    flight.moments.push({ stone: stone.copy(), gaps, room, offset })
  }

  if (was && leaves) {
    const { all } = shifts()
    const shift = own ? shiftOf(own.order, bands, all) : 0
    stone.leave(() => goal(scene, shift, stone), { ...leaves, tapX, middle: width / 2 })
  } else if (was) stone.phase = "in"

  if (was) {
    const first = shifts()
    record(first.all, first.offset)
    for (let i = 0; i < LONGEST; i++) {
      gaps = gaps.map((gap) => ({ ...gap, left: closing(gap, stone.at.h, SECONDS) })).filter(({ left }) => left > 0)
      if (anchor) from = mix(from, anchor.to, 1 - Math.pow(0.84, SECONDS * 60))
      let { all } = shifts()
      if (own && stone.phase !== "go") {
        const top = own.box.y + shiftOf(own.order, bands, all)
        room = Math.max(0, Math.min(own.box.height, stone.at.cy + stone.at.h / 2 - top) - own.closed)
        all = shifts().all
      }
      const shift = own ? shiftOf(own.order, bands, all) : 0
      const moves = stone.step(SECONDS, () => goal(scene, shift, stone))
      if (!moves && !gaps.length && (!anchor || Math.abs(from - anchor.to) < 0.5)) break
      record(all, shifts().offset)
    }
  }
  gaps = []
  room = own ? own.box.height - own.closed : 0
  if (anchor) from = anchor.to
  stone.phase = "done"
  stone.rest(goal(scene, 0, stone))
  record(shifts().all, 0)
  flight.stride = flight.numbers.length / flight.moments.length
  return flight
}

/** How far a row is from its place at one moment. */
export function shiftAt({ bands, numbers, stride }: Flight, moment: number, order: number): number {
  const from = moment * stride + BEFORE_SHIFTS
  return shiftOf(order, bands, numbers.slice(from, from + bands.length + 1))
}
