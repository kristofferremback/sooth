import { expect, test } from "bun:test"
import { Director, type Element, type Host } from "../src/director"

const ROW = 46
const TOP = 32
const BOTTOM = 92

/** A phone with a list of 50 rows, which is scrolled as `at.scroll` says. */
function phone() {
  const at = { scroll: 0, open: 0 }
  const box = (y: () => number, height: () => number, inList = true) =>
    ({
      getBoundingClientRect: () => ({ x: 0, y: y() - (inList ? at.scroll : 0), width: 400, height: height() }),
    }) satisfies Element
  const still = (value: number) => () => value
  const director = new Director(() => Infinity)
  director.stageRef(box(still(0), still(800), false))
  director.list = {
    view: box(still(0), still(800), false),
    header: box(still(0), still(TOP)),
    footer: box(() => TOP + 50 * ROW + at.open, still(BOTTOM)),
  }
  const host = (id: string, kind: Host["kind"], element: Element, order: number): Host => ({
    id,
    kind,
    element,
    order,
    content: null,
    chews: false,
    seat: 60,
    right: 320,
  })
  director.enter(host("dock", "dock", box(still(708), still(BOTTOM), false), 0))
  const next = () => director.next(TOP, BOTTOM)!.flight.scrollTo
  const open = (order: number, height: number) => {
    const y = still(TOP + order * ROW)
    director.rows.set(`${order}`, { element: box(y, still(ROW)), order })
    director.press(`${order}`)
    at.open = height - ROW
    director.enter(host(`${order}`, "row", box(y, still(height)), order))
    return next()
  }
  next()
  return { director, at, next, open }
}

test("should scroll the list so far that all of a pressed row can be seen", () => {
  const { open } = phone()
  expect(open(2, 240)).toBe(-1)
  expect(phone().open(14, 240)).toBe(TOP + 14 * ROW + 240 - (800 - BOTTOM))
})

test("should leave the list alone when something else changes while someone reads on", () => {
  for (const scroll of [900, 1500]) {
    const { director, at, next, open } = phone()
    open(2, 1400)
    at.scroll = scroll
    director.awaited.add({})
    expect(next()).toBe(-1)
  }
})
