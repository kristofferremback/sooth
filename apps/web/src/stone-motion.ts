import { mix } from "@sooth/client/one-stone"

/** The height of the stone, which all its other measures follow. The other numbers here are in the mark's own units. */
export const STONE = 40
const HEIGHT = 90
/** In pixels. */
const UNIT = STONE / HEIGHT
const BASE_Y = 98
const MIDDLE_Y = 53
const HALF = 43
const LONG_HALF = ((37 / 12) * HEIGHT) / 2
/** How far in from its ends the outline of the long stone begins to bend. */
const LONG_BEND = 71
export const LONG = 2 * LONG_HALF * UNIT
/** How its ends bend, for what has to fit behind them. */
export const BEND = { side: LONG_BEND * UNIT, top: 58 * UNIT, bottom: 32 * UNIT }
export const RIM = 1.5

const MOUTH = 8
const POINTS = 48
const LEVEL_MS = 50
const MOUTH_MS = 48
/** A few bites and a gulp. */
const MEAL_MS = 1_900
const BITES_MS = 1_500
const BITE_MS = 375

type Expression = "rest" | "listening" | "eating" | "chewing" | "written"

const reduced = matchMedia("(prefers-reduced-motion: reduce)")
export const moves = () => !reduced.matches

/** How much of the way to where it should be something goes in `ms` when it takes about `time` to get there. */
export const follow = (ms: number, time: number) => 1 - Math.exp(-ms / time)

/** Where a stone that chews is in its meal: how far down its jaw is, how far to the side, and how much it swallows. */
export function chewing(ms: number): { jaw: number; side: number; gulp: number } {
  const part = ms % MEAL_MS
  if (part > BITES_MS) return { jaw: 1, side: 0, gulp: Math.sin(((part - BITES_MS) / (MEAL_MS - BITES_MS)) * Math.PI) }
  const bite = (part / BITE_MS) * 2 * Math.PI
  return { jaw: Math.cos(bite), side: Math.sin(bite), gulp: 0 }
}

/** Moves with some weight, and past where it should be before it comes to rest. */
class Spring {
  speed = 0
  goal: number

  constructor(
    public value: number,
    private readonly stiffness: number,
    private readonly damping: number,
  ) {
    this.goal = value
  }

  get moves(): boolean {
    return Math.abs(this.goal - this.value) > 0.001 || Math.abs(this.speed) > 0.01
  }

  step(ms: number): void {
    const steps = 4
    const part = ms / 1_000 / steps
    for (let i = 0; i < steps; i++) {
      this.speed += ((this.goal - this.value) * this.stiffness - this.speed * this.damping) * part
      this.value += this.speed * part
    }
  }
}

/** The pebble with its mouth, which can grow long. */
export class StoneMotion {
  /** From 0 for the pebble to 1 for the long stone. */
  stretch = 0
  /** Towards the words: -1 when they are on its left. */
  ahead = -1
  /** The microphone's, from 0 to 1. */
  level = 0

  private expression: Expression = "rest"
  private readonly x = new Float32Array(POINTS + 1)
  private readonly y = new Float32Array(POINTS + 1)
  private openness = 0
  /** How far the lips are from the line where they meet. */
  private gape = 0
  /** In degrees, from the middle of the base. */
  private readonly lean = new Spring(0, 190, 15)
  /** What it gains in height it loses in width. */
  private readonly height = new Spring(1, 420, 20)
  private readonly hop = new Spring(0, 300, 14)
  private since = 0
  private now = 0

  constructor() {
    this.moveMouth(1)
  }

  express(expression: Expression): void {
    if (this.expression === expression) return
    const ate = this.expression === "eating" || this.expression === "chewing"
    if (expression === "written" && ate && moves()) {
      this.hop.speed = -150
      this.height.speed = 1.6
    }
    this.expression = expression
    this.since = performance.now()
  }

  get eats(): boolean {
    return this.expression === "eating"
  }

  /** False when nothing will change by itself any more. */
  step(now: number): boolean {
    const ms = Math.min(100, now - this.now)
    this.now = now
    const listening = this.expression === "listening"
    this.openness += ((listening ? this.level : 0) - this.openness) * follow(ms, LEVEL_MS)
    const away = this.moveMouth(moves() ? follow(ms, MOUTH_MS) : 1)
    this.moveBody(ms)
    const still = this.expression === "rest" || this.expression === "written" || (!moves() && !listening)
    const springs = this.lean.moves || this.height.moves || this.hop.moves
    return !still || springs || away > 0.05 || this.openness > 0.005
  }

  private get chews(): boolean {
    return this.expression === "chewing" && moves()
  }

  private get meal() {
    return this.chews ? chewing(this.now - this.since) : null
  }

  private moveBody(ms: number): void {
    this.lean.goal = 0
    this.height.goal = 1
    if (this.expression === "eating") {
      this.lean.goal = 7 * this.ahead
      this.height.goal = 1.05
    } else if (this.meal) {
      const { jaw, side, gulp } = this.meal
      if (gulp > 0) {
        this.height.goal = 1 + 0.1 * gulp
      } else {
        this.lean.goal = -2.5 * this.ahead * side
        this.height.goal = 0.97 + 0.055 * jaw
      }
    }
    for (const spring of [this.lean, this.height, this.hop]) spring.step(ms)
  }

  /** Returns how far the mouth still is from where it should be. */
  private moveMouth(part: number): number {
    const { stretch, ahead, chews, expression } = this
    const smile = expression === "listening" ? 1 - Math.min(1, this.openness * 2.2) : 1
    const half = mix(23, 53, stretch)
    const ends = mix(62, 50, stretch)
    const depth = mix(7, 11, stretch) * smile
    const { jaw, side, gulp } = this.meal ?? { jaw: 0, side: 0, gulp: 0 }
    const open = expression === "eating" ? 15 : expression === "chewing" && !chews ? 9 : 0

    /** For a point of the mouth, with `v` going from -1 to 1. */
    const shape = (u: number, v: number): [x: number, y: number] => {
      if (expression === "written") return v < 0 ? [-6 + 13 * v, 75 + 13 * v] : [-6 + 26 * v, 75 - 29 * v]
      if (expression === "eating") return [8 * ahead - 13 * Math.cos(Math.PI * u), 61]
      if (chews && gulp > 0) return [13 * v, 62 - 7 * gulp + 4 * (1 - v * v)]
      if (chews) return [-6 * ahead * side + v * (15 - 2 * jaw), 63 - 3 * jaw + 6.5 * jaw * (1 - v * v)]
      if (expression === "chewing") return [13 * v, 62]
      return [v * half, ends + (1 - v * v) * depth]
    }

    let away = Math.abs(open - this.gape)
    this.gape += (open - this.gape) * part
    for (let i = 0; i <= POINTS; i++) {
      const u = i / POINTS
      const [x, y] = shape(u, 2 * u - 1)
      away = Math.max(away, Math.abs(x - this.x[i]!), Math.abs(y - this.y[i]!))
      this.x[i]! += (x - this.x[i]!) * part
      this.y[i]! += (y - this.y[i]!) * part
    }
    return away
  }

  /** Around the middle of the stone, in pixels. */
  draw(canvas: CanvasRenderingContext2D, colors: { edge: string; stone: string; onStone: string }): void {
    canvas.save()
    canvas.scale(UNIT, UNIT)
    canvas.translate(0, -MIDDLE_Y)
    this.pose(canvas)
    const body = shapeBody(this.stretch)
    canvas.lineJoin = "round"
    canvas.lineCap = "round"
    canvas.strokeStyle = colors.edge
    canvas.lineWidth = (2 * RIM) / UNIT
    canvas.stroke(body)
    canvas.fillStyle = colors.stone
    canvas.fill(body)
    canvas.strokeStyle = colors.onStone
    canvas.lineWidth = MOUTH
    canvas.stroke(this.shapeMouth())
    canvas.restore()
  }

  /** Stretches and leans what is drawn next from the middle of its base. The long stone stands still. */
  private pose(canvas: CanvasRenderingContext2D): void {
    const part = 1 - this.stretch
    const tall = 1 + (this.height.value - 1) * part
    canvas.translate(0, BASE_Y + this.hop.value * part)
    canvas.rotate((this.lean.value * part * Math.PI) / 180)
    canvas.scale(2 - tall, tall)
    canvas.translate(0, -BASE_Y)
  }

  private shapeMouth(): Path2D {
    const { x, y, gape } = this
    const ms = moves() ? this.now - this.since : 0
    const path = new Path2D()
    for (let i = 0; i <= POINTS; i++) {
      const u = i / POINTS
      const bow = Math.sin(Math.PI * u)
      const wave = 24 * Math.sin(u * 19 - ms / 85) + 8 * Math.sin(u * 31 + ms / 60)
      const swell = Math.max(0, bow) ** 0.8 * this.openness * this.stretch
      path.lineTo(x[i]!, y[i]! + wave * swell + gape * bow)
    }
    if (gape < 0.05) return path
    for (let i = POINTS - 1; i > 0; i--) path.lineTo(x[i]!, y[i]! - gape * Math.sin((Math.PI * i) / POINTS))
    path.closePath()
    return path
  }
}

/** The mark's `M7 66C7 32 24 8 50 8s43 24 43 58c0 22-16 32-43 32S7 88 7 66Z`, drawn apart at its middle. */
function shapeBody(stretch: number): Path2D {
  const end = mix(HALF, LONG_HALF, stretch)
  const bend = mix(HALF, LONG_BEND, stretch)
  const flat = end - bend
  const top = flat + (bend * 26) / HALF
  const bottom = flat + (bend * 27) / HALF
  const body = new Path2D()
  body.moveTo(-end, 66)
  body.bezierCurveTo(-end, 32, -top, 8, -flat, 8)
  body.lineTo(flat, 8)
  body.bezierCurveTo(top, 8, end, 32, end, 66)
  body.bezierCurveTo(end, 88, bottom, 98, flat, 98)
  body.lineTo(-flat, 98)
  body.bezierCurveTo(-bottom, 98, -end, 88, -end, 66)
  body.closePath()
  return body
}
