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

/** When he has seen the new word, gets it, and is done being happy about it. */
const LOOKS_MS = 350
const GETS_MS = 1_100
const HAPPY_MS = 3_400
const HOPS_AGAIN_MS = GETS_MS + 340
const EYES_MS = 45
/** Inside of an open mouth. */
const DARK = "#0b1424"

type Expression = "rest" | "listening" | "eating" | "chewing" | "written" | "learning"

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
  /** How far his eyes are open. He only has them while he learns. */
  private readonly eyes = new Spring(0, 260, 16)
  /** From dots for eyes to arcs, and from a small mouth to a big one. */
  private glee = 0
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
    const before = this.now - this.since
    this.now = now
    if (this.expression === "learning" && moves()) {
      const passes = (at: number) => before < at && now - this.since >= at
      if (passes(GETS_MS)) this.hop.speed = -190
      if (passes(HOPS_AGAIN_MS)) this.hop.speed = -120
    }
    const listening = this.expression === "listening"
    this.openness += ((listening ? this.level : 0) - this.openness) * follow(ms, LEVEL_MS)
    const away = this.moveMouth(moves() ? follow(ms, MOUTH_MS) : 1) + this.moveEyes(ms)
    this.moveBody(ms)
    const still =
      this.expression === "rest" ||
      this.expression === "written" ||
      (this.expression === "learning" && this.lesson === "over") ||
      (!moves() && !listening)
    const springs = this.lean.moves || this.height.moves || this.hop.moves
    return !still || springs || away > 0.05 || this.openness > 0.005
  }

  /** How far he is with it. */
  private get lesson(): "sees" | "looks" | "happy" | "over" | null {
    if (this.expression !== "learning") return null
    if (!moves()) return "happy"
    const ms = this.now - this.since
    return ms < LOOKS_MS ? "sees" : ms < GETS_MS ? "looks" : ms < HAPPY_MS ? "happy" : "over"
  }

  /** Returns how far they still have to go. */
  private moveEyes(ms: number): number {
    const { lesson } = this
    this.eyes.goal = lesson && lesson !== "over" ? 1 : 0
    const glee = lesson === "happy" ? 1 : 0
    if (moves()) this.eyes.step(ms)
    else this.eyes.value = this.eyes.goal
    // They stay happy until they are gone.
    if (glee || this.eyes.value < 0.05) this.glee += (glee - this.glee) * (moves() ? follow(ms, EYES_MS) : 1)
    return this.eyes.moves ? 1 : Math.abs(glee - this.glee)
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
    } else if (this.lesson === "looks") {
      this.lean.goal = 7 * this.ahead
      this.height.goal = 1.07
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
    const { lesson } = this
    const open =
      expression === "eating"
        ? 15
        : expression === "chewing" || lesson === "happy"
          ? chews
            ? 0
            : 9
          : lesson === "looks"
            ? 2.5
            : 0

    /** For a point of the mouth, with `v` going from -1 to 1. */
    const shape = (u: number, v: number): [x: number, y: number] => {
      if (expression === "written") return v < 0 ? [-6 + 13 * v, 75 + 13 * v] : [-6 + 26 * v, 75 - 29 * v]
      if (expression === "eating") return [8 * ahead - 13 * Math.cos(Math.PI * u), 61]
      if (chews && gulp > 0) return [13 * v, 62 - 7 * gulp + 4 * (1 - v * v)]
      if (chews) return [-6 * ahead * side + v * (15 - 2 * jaw), 63 - 3 * jaw + 6.5 * jaw * (1 - v * v)]
      if (expression === "chewing") return [13 * v, 62]
      if (lesson === "looks") return [6 * ahead + 7 * v, 65]
      // Its upper lip is straight.
      if (lesson === "happy") return [19 * v, 60 + 9 * Math.sin(Math.PI * u)]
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
    const mouth = this.shapeMouth()
    if (this.lesson && this.gape > 1) {
      canvas.fillStyle = DARK
      canvas.fill(mouth)
    }
    canvas.strokeStyle = canvas.fillStyle = colors.onStone
    canvas.lineWidth = mix(MOUTH, 6, this.glee)
    canvas.stroke(mouth)
    this.drawEyes(canvas)
    canvas.restore()
  }

  /** Two dots, which become ^^ when he gets it. */
  private drawEyes(canvas: CanvasRenderingContext2D): void {
    const open = this.eyes.value * (1 - this.stretch)
    if (open < 0.05) return
    const happy = 2 * this.glee - 1
    const looks = this.lesson === "looks" ? 1.2 : 1
    for (const side of [-1, 1]) {
      const x = 14 * side + this.lean.value * 0.9
      canvas.beginPath()
      if (happy > 0) {
        for (let v = -1; v <= 1; v += 0.1) canvas.lineTo(x + 7.5 * open * v, 37 + 8 * happy * open * v * v)
        canvas.lineWidth = 6 * Math.min(1, open)
        canvas.stroke()
      } else {
        canvas.ellipse(x, 41, 5.2 * open, 6.6 * open * looks * Math.max(0.3, -happy), 0, 0, 2 * Math.PI)
        canvas.fill()
      }
    }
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
