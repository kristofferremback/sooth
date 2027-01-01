/**
 * How the stone moves. There is only one: it has a place, a size, an arm, a mouth and a speed, and keeps them whatever it
 * is asked to be next. Who draws it says where it should be, measured in pixels from the top left of the window.
 */

export interface StonePlace {
  /** Its middle. */
  cx: number
  cy: number
  w: number
  h: number
  /** How far its arm reaches towards what is beside it, from 0 to 1. */
  arm: number
  /** What the arm reaches for: its left edge, its middle and its height. */
  armX?: number
  armY?: number
  armHeight?: number
  /** Its mouth, from its middle. */
  mouthX: number
  mouthY: number
  mouthWidth: number
  /** How much it smiles. */
  smile: number
  /** From 0 for straighter sides once it is large, which hold more, to 1 for a pebble of any size. */
  egg?: number
  /** Where the hollow in the dock is. */
  seat: number
}
type Part = keyof StonePlace

/** Stiffness and damping. */
const SPRINGS: Record<Part, readonly [number, number]> = {
  cx: [210, 22],
  cy: [210, 22],
  w: [300, 27],
  h: [290, 23],
  arm: [520, 40],
  armX: [420, 36],
  armY: [420, 32],
  armHeight: [420, 36],
  mouthX: [260, 21],
  mouthY: [260, 21],
  mouthWidth: [300, 24],
  smile: [200, 16],
  egg: [300, 27],
  seat: [230, 22],
}
const PARTS = Object.keys(SPRINGS) as Part[]
const NO_SPEED = Object.fromEntries(PARTS.map((part) => [part, 0])) as Record<Part, number>
const FULL_TURN = Math.PI * 2
/** An arm shorter than this isn't drawn. */
const NO_ARM = 0.02

export const mix = (from: number, to: number, part: number) => from + (to - from) * part
export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

/** `go` on its way over everything, `in` when it takes its place, and `done` when it is still. */
export type Phase = "go" | "in" | "done"

/** A tap says which side of the stone the finger is. */
export interface Leaving {
  tapX: number
  /** The middle of the window. */
  middle: number
  /** It rolls there, over everything else. Otherwise it only changes its shape. */
  rolls: boolean
  toRow: boolean
  fromDock: boolean
}

export class OneStone {
  at: StonePlace
  readonly speed = { ...NO_SPEED }
  /** In radians. */
  turn = 0
  phase: Phase = "done"
  /** How far it goes. */
  total = 0
  private turning = 0
  private direction = 1
  private armWaits = false

  constructor(
    at: StonePlace,
    /** It is beside what it is about, and reaches for it. */
    public beside = false,
  ) {
    this.at = { ...at }
  }

  /** So that what draws it ahead of time can come back to any moment of it. */
  copy(): OneStone {
    const copy = new OneStone(this.at, this.beside)
    Object.assign(copy.speed, this.speed)
    copy.turn = this.turn
    copy.phase = this.phase
    copy.total = this.total
    copy.turning = this.turning
    copy.direction = this.direction
    copy.armWaits = this.armWaits
    return copy
  }

  /** From wherever it is, however fast it goes. */
  leave(goal: () => StonePlace, { tapX, middle, rolls, toRow, fromDock }: Leaving): void {
    this.phase = "in"
    this.armWaits = false
    if (this.beside) {
      const { armY } = goal()
      this.armWaits = armY !== undefined && (this.at.arm < 0.3 || Math.abs((this.at.armY ?? 0) - armY) > 110)
    }
    if (!rolls) return
    this.phase = "go"
    // Until it is known, for a goal that depends on it.
    this.total = 300
    const { cx, cy } = goal()
    const [x, y] = [cx - this.at.cx, cy - this.at.cy]
    this.total = Math.hypot(x, y)
    const sideways = Math.abs(x) > Math.abs(y) * 0.8
    this.direction = sideways ? Math.sign(x) || 1 : (Math.sign(y) || 1) * (tapX < middle ? -1 : 1)
    if (toRow && this.total > 60) this.speed.cx += clamp((tapX - middle) * 4, -700, 700)
    if (toRow && fromDock) this.speed.cy -= 500
  }

  /** False when it won't move by itself any more. */
  step(seconds: number, goal: () => StonePlace): boolean {
    let to = goal()
    if (this.phase === "go" && Math.hypot(to.cx - this.at.cx, to.cy - this.at.cy) < Math.max(26, this.total * 0.24)) {
      this.phase = "in"
      to = goal()
    }
    if (this.armWaits && this.at.arm < 0.06 && this.at.w > to.w * 0.62) {
      this.armWaits = false
      for (const part of ["armX", "armY", "armHeight"] as const) {
        this.at[part] = to[part]
        this.speed[part] = 0
      }
    }
    if (this.armWaits) to = { ...to, arm: 0, armY: undefined }
    let moves = this.phase === "go" || this.armWaits
    for (const part of PARTS) {
      const end = to[part]
      if (end === undefined) continue
      const [stiffness, damping] = SPRINGS[part]
      let value = this.at[part] ?? end
      let speed = this.speed[part]
      for (let half = 0; half < 2; half++) {
        speed += (((end - value) * stiffness - speed * damping) * seconds) / 2
        value += (speed * seconds) / 2
      }
      this.at[part] = value
      this.speed[part] = speed
      const near = part === "arm" || part === "smile" || part === "egg" ? 0.01 : 0.4
      if (Math.abs(speed) > 4 || Math.abs(end - value) > near) moves = true
    }
    return this.roll(seconds) || moves
  }

  /** It rolls as far as it goes, and ends up on its base. */
  private roll(seconds: number): boolean {
    if (this.phase === "go") {
      const { cx, cy } = this.speed
      const small = clamp((170 - this.at.w) / 70, 0, 1)
      const radius = Math.max(24, (this.at.w + this.at.h) / 4)
      this.turning = ((this.direction * Math.hypot(cx, cy)) / radius) * small
      this.turn += this.turning * seconds
      return true
    }
    const turns = this.turn / FULL_TURN
    const [below, above] = [Math.floor(turns), Math.ceil(turns)]
    const end = this.direction > 0 ? (turns - below > 0.2 ? above : below) : above - turns > 0.2 ? below : above
    const left = end * FULL_TURN - this.turn
    if (Math.abs(left) < 0.02 && Math.abs(this.turning) < 0.3) {
      this.turn = this.turning = 0
      return false
    }
    this.turning += (left * 190 - this.turning * 23) * seconds
    this.turn += this.turning * seconds
    return true
  }

  /** Where it should be, at once. */
  rest(place: StonePlace): void {
    this.phase = "done"
    this.at = { ...place }
    Object.assign(this.speed, NO_SPEED)
    this.turn = this.turning = 0
    this.armWaits = false
  }

  /** Speed makes it long the way it goes, and thin across. A large one gives in less. */
  private pose() {
    const { w } = this.at
    const speed = Math.hypot(this.speed.cx, this.speed.cy)
    const [x, y] = speed ? [this.speed.cx / speed, this.speed.cy / speed] : [0, 0]
    const loose = clamp((230 - w) / 130, this.beside ? 0.25 : 0.12, 1)
    const much = Math.min(0.34, speed / 5_200) * loose
    const whole = Math.atan2(Math.sin(this.turn), Math.cos(this.turn))
    return {
      wide: 1 + much * (x * x - 0.75 * y * y),
      tall: 1 + much * (y * y - 0.75 * x * x),
      turn: whole * clamp((250 - w) / 90, 0, 1),
    }
  }

  /** What to draw. `body` follows `commands`, and `mouth` is a curve from one end through its middle to the other. */
  draw(): StoneShape {
    const { at } = this
    const { wide, tall, turn } = this.pose()
    const reaches = this.beside && at.arm > NO_ARM
    const points = outline(at, reaches ? wide : 1, reaches ? tall : 1, this.beside)
    const [sin, cos] = [Math.sin(turn), Math.cos(turn)]
    const [scaleX, scaleY] = reaches ? [1, 1] : [wide, tall]
    const place = (points: number[]) => {
      for (let i = 0; i < points.length; i += 2) {
        const [x, y] = [points[i]!, points[i + 1]!]
        points[i] = at.cx + (x * cos - y * sin) * scaleX
        points[i + 1] = at.cy + (x * sin + y * cos) * scaleY
      }
      return points
    }
    const half = at.mouthWidth / 2
    const bend = at.mouthWidth * 0.3 * at.smile
    const { mouthX: x, mouthY: y } = at
    return {
      body: place(points),
      mouth: place([x - half, y - bend / 2, x, y + bend * 1.1, x + half, y - bend / 2]),
      lips: clamp(at.mouthWidth * 0.16, 3.2, 26),
    }
  }
}

export interface StoneShape {
  body: number[]
  mouth: number[]
  /** How thick the mouth is. */
  lips: number
}

const SHELL = "MCLCLCLCZ"
const ARM = "MLLLCLCCLCLLLZ"
/** The commands never change, so any two of its shapes can turn into each other. */
export const commands = (beside: boolean) => (beside ? SHELL + ARM : SHELL)

/** An egg that stands on its wide end, and a large one with straighter sides. Measured from its middle. */
function outline(at: StonePlace, wide: number, tall: number, beside: boolean): number[] {
  const [w, h] = [at.w * wide, at.h * tall]
  const [right, bottom] = [w / 2, h / 2]
  const [left, top] = [-right, -bottom]
  /** From 0 for the pebble to 1 for one that holds something. */
  const large = clamp((w - 90) / 170, 0, 1) * (1 - (at.egg ?? 0))
  const shoulder = w * mix(0.5, beside ? 0.34 : 0.27, large)
  const base = w * mix(0.5, beside ? 0.36 : 0.34, large)
  const upper = mix(h * 0.62, Math.min(h * 0.62, beside ? 330 : 150), large)
  const lower = mix(h * 0.38, Math.min(h * 0.38, beside ? 190 : 120), large)
  const round = 0.36

  // Its left side makes room for where the arm begins.
  const flare = 18 * at.arm
  const armHeight = at.armHeight ?? 30
  const armTop = clamp((at.armY ?? at.cy) - at.cy - armHeight / 2, top + flare + 26, bottom - armHeight - flare - 26)
  const room = Math.min(1, at.arm * 3)
  const upperLeft = mix(upper, clamp(armTop - flare - top, 24, upper), room)
  const lowerLeft = mix(lower, clamp(bottom - (armTop + armHeight + flare), 24, lower), room)

  // prettier-ignore
  const shell = [
    left, top + upperLeft,
    left, top + upperLeft * 0.34, left + shoulder * round, top, left + shoulder, top,
    right - shoulder * mix(1, 1.12, large), top,
    right - shoulder * round, top, right, top + upper * 0.36, right, top + upper,
    right, bottom - lower,
    right, bottom - lower * 0.3, right - base * round, bottom, right - base, bottom,
    left + base * mix(1, 0.92, large), bottom,
    left + base * round, bottom, left, bottom - lowerLeft * 0.3, left, bottom - lowerLeft,
  ]
  if (!beside) return shell
  const inside = left + w * 0.4
  if (at.arm <= NO_ARM) {
    for (let i = 0; i < 21; i++) shell.push(inside, 0)
    return shell
  }

  const armBottom = armTop + armHeight
  const tip = armHeight / 2
  const reach = left - (left - ((at.armX ?? at.cx) - at.cx)) * at.arm
  const hand = Math.min(reach + tip, left - flare)
  // It goes around the same way as the shell, or there would be a hole where they meet.
  // prettier-ignore
  shell.push(
    inside, armBottom,
    left + 30, armBottom,
    left + 30, armBottom + flare,
    left, armBottom + flare,
    left, armBottom + flare * 0.4, left - flare * 0.4, armBottom, left - flare, armBottom,
    hand, armBottom,
    hand - tip * 0.6, armBottom, hand - tip, armTop + armHeight * 0.78, hand - tip, armTop + tip,
    hand - tip, armTop + armHeight * 0.22, hand - tip * 0.6, armTop, hand, armTop,
    left - flare, armTop,
    left - flare * 0.4, armTop, left, armTop - flare * 0.4, left, armTop - flare,
    left + 30, armTop - flare,
    left + 30, armTop,
    inside, armTop,
  )
  return shell
}

/** On its way to a row it is small. To one nearby it only pulls itself together a little. */
export function towards(
  row: { middle: number; h: number; seat: number; total: number },
  { tapX, width }: { tapX: number; width: number },
): StonePlace {
  const near = clamp(1 - row.total / 300, 0, 0.62)
  return {
    cx: mix(clamp(tapX, 50, width - 50), width / 2, near),
    cy: row.middle,
    w: mix(62, width, near),
    h: mix(66, Math.min(row.h, 200), near),
    arm: 0,
    mouthX: 0,
    mouthY: mix(11, 30, near),
    mouthWidth: mix(28, 62, near),
    smile: 0.45,
    seat: row.seat,
  }
}

/** Room that a row made for the stone, under it. It closes behind the stone, and by itself when that is far away. */
export function closing(gap: { left: number; full: number }, stoneHeight: number, seconds: number): number {
  const small = 70
  const behind = clamp((stoneHeight - small) / Math.max(1, gap.full - small), 0, 1)
  return Math.max(0, Math.min(gap.left - seconds * 3, behind))
}

/** The dock is a long pebble with a hollow where the stone sits. It has the height of a finger, under room for him. */
export const DOCK = { height: 92, edge: 12, after: 80, slot: 56, top: 26, bottom: 80 }

/** The middle of one of `count` places in the dock. */
export const seatOf = (index: number, count: number, width: number) =>
  DOCK.edge + ((width - DOCK.after - DOCK.edge) / count) * (index + 0.5)

export const docked = (seat: number, top: number): StonePlace => ({
  cx: seat,
  cy: top + 29,
  w: 57,
  h: 60,
  arm: 0,
  mouthX: 0,
  mouthY: 15,
  mouthWidth: 21,
  smile: 1.15,
  seat,
})

export const DOCK_COMMANDS = "MLCCLCCLCCZ"

export function dockOutline(seat: number, right: number): number[] {
  const { edge, top, bottom } = DOCK
  const [corner, half, depth] = [27, 41, 39]
  // prettier-ignore
  return [
    edge + corner, top,
    Math.max(edge + corner, seat - half - 12), top,
    seat - half + 6, top, seat - half + 3, top + depth, seat, top + depth,
    seat + half - 3, top + depth, seat + half - 6, top, Math.min(right - corner, seat + half + 12), top,
    right - corner, top,
    right - 8, top, right, top + 14, right, top + 32,
    right, bottom - 6, right - 10, bottom, right - corner, bottom,
    edge + corner, bottom,
    edge + 9, bottom, edge, bottom - 7, edge, top + 33,
    edge, top + 13, edge + 9, top, edge + corner, top,
  ]
}
