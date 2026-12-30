import { expect, test } from "bun:test"
import { BEFORE_SHIFTS, fly, type Flight, type Gap, type Moment, type Place, type Scene } from "../src/flight"

const WIDTH = 400
const dock: Place = { kind: "dock", box: { x: 0, y: 760, width: WIDTH, height: 92 } }
const row = (order: number, y: number, height = 240): Place => ({
  kind: "row",
  box: { x: 6, y, width: 388, height },
  order,
  closed: 48,
  mouth: { x: 173, y: y + height - 40, width: 54, height: 48 },
})
const scene = (place: Place, more: Partial<Scene> = {}): Scene => ({
  width: WIDTH,
  place,
  seat: 60,
  dock: 320,
  tapX: 100,
  anchor: null,
  gaps: [],
  ...more,
})
const sizes = { M: 2, L: 2, C: 6, Z: 0 }
const count = (commands: string) =>
  [...commands].reduce((sum, command) => sum + sizes[command as keyof typeof sizes], 0)
const read = (flight: Flight, frame: number) => {
  const shifts = flight.bands.length + 1
  const stride = BEFORE_SHIFTS + shifts + count(flight.body) + count(flight.dock)
  expect(flight.numbers).toHaveLength(stride * flight.moments.length)
  const numbers = flight.numbers.slice(frame * stride, (frame + 1) * stride)
  return { opacity: numbers[1]!, shifts: numbers.slice(BEFORE_SHIFTS, BEFORE_SHIFTS + shifts) }
}
const last = (flight: Flight) => flight.moments.length - 1
const sit = () => fly(scene(dock), null, null).moments[0]!
const roll = { rolls: true, toRow: true, fromDock: true }

test("should be there at once when it comes from nowhere", () => {
  const flight = fly(scene(row(3, 200)), null, null)
  expect(flight.moments).toHaveLength(1)
  expect(read(flight, 0)).toEqual({ opacity: 1, shifts: [0, 0] })
})

test("should open a row under the finger while the rows after it make room", () => {
  const anchor = { order: 3, from: 200, to: 200 }
  const flight = fly(scene(row(3, 200), { anchor }), sit(), roll)
  expect(read(flight, 0)).toEqual({ opacity: 0, shifts: [0, 48 - 240] })
  expect(read(flight, last(flight))).toEqual({ opacity: 1, shifts: [0, 0] })
  expect(flight.lands).toBeGreaterThan(5)
  expect(flight.lands).toBeLessThan(last(flight))
  // Never up again, or they would tremble.
  const below = flight.moments.map((_, i) => read(flight, i).shifts[1]!)
  expect(below.every((shift, i) => i === 0 || shift > below[i - 1]! - 12)).toBe(true)
})

test("should keep the tapped row in its place while the one above it closes", () => {
  const open: Moment = fly(scene(row(1, 100)), null, null).moments[0]!
  const gaps: Gap[] = [{ id: "a", after: 1, room: 192, full: 240, left: 1 }]
  // Closed, the first one leaves row 4 192 higher than it was. The list has scrolled to make up for it.
  const place = row(4, 436)
  const flight = fly(scene(place, { gaps, anchor: { order: 4, from: 436, to: 436 } }), { ...open, room: 0 }, roll)
  flight.moments.forEach((_, i) => expect(read(flight, i).shifts[1]).toBeCloseTo(0, 5))
  expect(read(flight, 0).shifts[0]).toBeCloseTo(-192, 5)
  expect(read(flight, last(flight)).shifts).toEqual([0, 0, 0])
})

test("should turn around in the middle without a jump", () => {
  const first = fly(scene(row(3, 200), { anchor: { order: 3, from: 200, to: 200 } }), sit(), roll)
  const moment = first.moments[20]!
  const back = fly(
    scene(dock, { gaps: [{ id: "c", after: 3, room: moment.room, full: 240, left: 1 }] }),
    { ...moment, room: 0 },
    { rolls: true, toRow: false, fromDock: false },
  )
  expect(back.moments[0]!.stone.at.cy).toBe(moment.stone.at.cy)
  expect(read(back, 0).shifts[1]! - read(first, 20).shifts[1]!).toBeCloseTo(192, 5)
  expect(back.moments[last(back)]!.stone.at.w).toBeCloseTo(57, 5)
})

test("should reach for the row when it is beside the list", () => {
  const box = { x: 400, y: 0, width: 380, height: 360 }
  const beside: Place = {
    kind: "beside",
    box,
    content: { x: 440, y: 0, width: 300, height: 120 },
    row: { x: 80, y: 150, width: 300, height: 40 },
    mouth: { x: 545, y: 72, width: 90, height: 48 },
    shown: { x: 80, y: 0, width: 300, height: 360 },
  }
  const rest = fly(scene({ kind: "rest", box }, { dock: null }), null, null).moments[0]!
  const flight = fly(scene(beside, { dock: null }), rest, { rolls: false, toRow: true, fromDock: false })
  expect(flight.lands).toBe(0)
  const { at } = flight.moments[last(flight)]!.stone
  expect(at.arm).toBe(1)
  expect(at.armY).toBe(170)
  expect(at.cy + at.h / 2).toBeLessThan(360)
})
