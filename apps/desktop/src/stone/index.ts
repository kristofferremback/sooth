import type { Point, Rect, StoneBridge, StoneState } from "../shared"
import { findMicrophones, Recording } from "./microphone"
import { Panel } from "./panel"
import { rehearse } from "./rehearsal"

const sooth = (window as unknown as { sooth: StoneBridge }).sooth

/** From here on a press on the stone moves it. */
const DRAG_FROM = 4

let shapes: Rect[] = []
let pointer: Point | null = null
let over = false
/** Lets clicks through to what is under the window wherever it shows nothing. */
function hover(): void {
  const { x, y } = pointer ?? { x: -1, y: -1 }
  const now = shapes.some(
    (shape) => x >= shape.x && y >= shape.y && x < shape.x + shape.width && y < shape.y + shape.height,
  )
  if (now !== over) sooth.hover((over = now))
}
document.addEventListener("mousemove", ({ clientX, clientY }) => {
  pointer = { x: clientX, y: clientY }
  hover()
})
document.addEventListener("mouseleave", () => {
  pointer = null
  hover()
})

let latestState: StoneState | null = null
const panel = new Panel((latest) => {
  if (document.body.inert) return
  shapes = latest
  sooth.touchable(latest)
  hover()
})
sooth.onState((state) => {
  const isFirst = !latestState
  latestState = state
  if (!isFirst) {
    if (!document.body.inert) panel.show(state)
    return
  }
  const begin = () => {
    document.body.inert = false
    panel.show(latestState!)
  }
  if (!state.rehearsing) return begin()
  const isNeeded = () => latestState?.view.kind === "rest"
  void rehearse((scene) => panel.show(scene), state, isNeeded).then(() => {
    begin()
    sooth.rehearsed()
  })
})

let take: number | null = null
let recording: Recording | null = null
sooth.onMicrophone((next, name) => {
  take = next
  recording?.stop()
  recording =
    next === null
      ? null
      : new Recording(name, {
          level(level) {
            if (take !== next && take !== null) return
            panel.motion.level = level
            panel.wake()
          },
          audio: (pcm) => sooth.audio(next, pcm),
          ended: (error) => sooth.audioEnded(next, error),
          silenced: (silenced) => sooth.silenced(next, silenced),
          missing: (isMissing) => sooth.missing(next, isMissing),
        })
})
const tellMicrophones = () => void findMicrophones().then(sooth.microphones)
navigator.mediaDevices.addEventListener("devicechange", tellMicrophones)
tellMicrophones()

const on = (id: string, run: (event: MouseEvent) => void) => document.getElementById(id)!.addEventListener("click", run)
on("settings", () => sooth.press("settings"))
on("pebble", () => sooth.press("start"))
on("cancel", () => sooth.press("cancel"))
on("finish", () => sooth.press("finish"))
on("next-size", () => sooth.press("size"))
on("size", () => sooth.press("size"))
on("card", () => sooth.press("size"))
on("notice", ({ target }) => sooth.press((target as Element).closest("#action") ? "act" : "closeNotice"))
on("problem", (event) => {
  event.stopPropagation()
  sooth.press("closeProblem")
})
document.getElementById("notice")!.addEventListener("mouseenter", () => sooth.keepNotice(true))
document.getElementById("notice")!.addEventListener("mouseleave", () => sooth.keepNotice(false))

let from: Point | null = null
let dragging = false
/** What is pressed while control is held, as it is in the shortcut. A Mac never makes a click of that. */
let pressed: HTMLElement | null = null
document.addEventListener("contextmenu", (event) => {
  event.preventDefault()
  pressed = (event.target as Element).closest("button, #problem, #card, #notice")
})
document.addEventListener("pointerdown", () => (dragging = false), { capture: true })
for (const id of ["rest", "buttons"]) {
  const grip = document.getElementById(id)!
  grip.addEventListener("pointerdown", ({ button, screenX: x, screenY: y }) => {
    if (button === 0) from = { x, y }
  })
  grip.addEventListener(
    "click",
    (event) => {
      if (dragging) event.stopPropagation()
      dragging = false
    },
    { capture: true },
  )
}
// Not on the stone itself, which a quick pointer has left before it is seen to move.
document.addEventListener("pointermove", (event) => {
  if (!from) return
  if (!dragging) {
    if (Math.hypot(event.screenX - from.x, event.screenY - from.y) < DRAG_FROM) return
    dragging = true
    // Not before, as then the buttons would never see a click.
    document.body.setPointerCapture(event.pointerId)
    panel.hold(true)
    sooth.dragStart(from)
  }
  sooth.dragMove()
})
for (const end of ["pointerup", "pointercancel"]) {
  document.addEventListener(end, () => {
    if (from && dragging) {
      sooth.dragEnd()
      panel.hold(false)
    }
    if (end === "pointerup" && !dragging) pressed?.click()
    from = pressed = null
  })
}
