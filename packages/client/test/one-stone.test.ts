import { expect, test } from "bun:test"
import {
  commands,
  docked,
  DOCK_COMMANDS,
  dockOutline,
  OneStone,
  seatOf,
  towards,
  type StonePlace,
} from "../src/one-stone"

const FRAME = 1 / 60
const NUMBERS: Record<string, number> = { M: 2, L: 2, C: 6, Z: 0 }
const count = (commands: string) => [...commands].reduce((sum, command) => sum + NUMBERS[command]!, 0)

const width = 390
const seat = seatOf(0, 3, width)
const dock = docked(seat, 700)
const row = (stone: OneStone, middle: number, h = 240): StonePlace =>
  stone.phase === "go"
    ? towards({ middle, h, seat, total: stone.total }, { tapX: 80, width })
    : { cx: width / 2, cy: middle + h / 2, w: 370, h, arm: 0, mouthX: 0, mouthY: 90, mouthWidth: 54, smile: 1, seat }

/** The number of frames it took. */
function arrive(stone: OneStone, goal: () => StonePlace): number {
  let frames = 0
  while (stone.step(FRAME, goal)) {
    frames++
    const shape = stone.draw()
    expect(shape.body).toHaveLength(count(commands(stone.beside)))
    expect([...shape.body, ...shape.mouth, shape.lips].every(Number.isFinite)).toBe(true)
    if (frames > 200) throw new Error("It never comes to rest")
  }
  return frames
}

test("should roll to a row, come to rest on its base there, and go back to the dock", () => {
  const stone = new OneStone(dock)
  const toRow = () => row(stone, 200)
  stone.leave(toRow, { tapX: 80, middle: width / 2, rolls: true, toRow: true, fromDock: true })
  expect(stone.phase).toBe("go")
  const frames = arrive(stone, toRow)
  expect(frames).toBeGreaterThan(20)
  expect(frames).toBeLessThan(75)
  expect(stone.turn).toBe(0)
  expect(stone.at.cy).toBeCloseTo(320, 0)
  stone.leave(() => dock, { tapX: 80, middle: width / 2, rolls: true, toRow: false, fromDock: false })
  arrive(stone, () => dock)
  expect(stone.at.w).toBeCloseTo(57, 0)
})

test("should turn around on its way without a jump", () => {
  const stone = new OneStone(dock)
  const first = () => row(stone, 150)
  stone.leave(first, { tapX: 80, middle: width / 2, rolls: true, toRow: true, fromDock: true })
  for (let i = 0; i < 10; i++) stone.step(FRAME, first)
  const before = stone.draw().body
  const copy = stone.copy()
  const second = () => row(stone, 600)
  stone.leave(second, { tapX: 80, middle: width / 2, rolls: true, toRow: true, fromDock: false })
  stone.step(0.001, second)
  const farthest = Math.max(...stone.draw().body.map((value, i) => Math.abs(value - before[i]!)))
  expect(farthest).toBeLessThan(6)
  expect(copy.draw().body).toEqual(before)
  arrive(stone, second)
})

test("should reach for the row beside it, and pull its arm in before it reaches for one far away", () => {
  const beside = (armY: number): StonePlace => ({
    ...{ cx: 900, cy: 400, w: 600, h: 500, arm: 1, armX: 200, armY, armHeight: 34 },
    ...{ mouthX: 0, mouthY: 200, mouthWidth: 96, smile: 1, seat: 0 },
  })
  const stone = new OneStone(beside(300), true)
  const leaving = { tapX: 300, middle: 640, rolls: false, toRow: true, fromDock: false }
  expect(Math.min(...stone.draw().body.filter((_, i) => i % 2 === 0))).toBeCloseTo(200, 0)
  stone.leave(() => beside(600), leaving)
  let shortest = 1
  while (stone.step(FRAME, () => beside(600))) {
    shortest = Math.min(shortest, stone.at.arm)
    if (stone.at.arm > 0.1 && shortest < 0.06) expect(stone.at.armY).toBeCloseTo(600, 0)
  }
  expect(shortest).toBeLessThan(0.06)
  expect(stone.at.arm).toBeCloseTo(1, 1)
})

test("should have as many numbers for the dock as its commands take", () => {
  expect(dockOutline(seat, width - 80)).toHaveLength(count(DOCK_COMMANDS))
})
