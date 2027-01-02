import { join } from "node:path"
import { app, BrowserWindow, screen, type Display, type Rectangle } from "electron"
import { LONG, STONE } from "@sooth/web/stone-motion"
import type { Point, Rect, StoneState, StoneView } from "../shared"
import type { PrefsFile } from "./prefs"

/** Room for the largest card on every side of the stone, so that the window never has to change its size. */
const WIDTH = 920
const HEIGHT = 740
/** Between the stone and the edge of the screen, at least. Sideways there is room for the long one, which never moves. */
const AIR = 12
const EDGE = { x: Math.ceil(LONG / 2) + AIR, y: STONE / 2 + AIR }
/** On Linux the window ends where this does, also for what is drawn: the rim, and a stone that hops. */
const MARGIN = 14

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value))

/** The small window over everything that has the stone in it. */
export class StoneWindow {
  readonly window: BrowserWindow
  private view: StoneView = { kind: "rest" }
  private middle: Point = { x: 0, y: 0 }
  private rehearsing = process.platform === "darwin"
  /** From the pointer to the middle of the stone, while it is dragged. */
  private grip: Point | null = null
  private over = false

  constructor(
    private readonly prefs: PrefsFile,
    private readonly showsWords: () => boolean,
    /** Whether the pointer is on something that can be clicked, on a Mac. */
    private readonly pointed: (atStone: boolean) => void,
    url: string,
  ) {
    this.window = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // What someone writes in keeps the focus.
      focusable: false,
      acceptFirstMouse: true,
      enableLargerThanScreen: true,
      // What isn't seen at all isn't drawn either.
      ...(process.platform === "darwin" && { type: "panel", opacity: 0.01 }),
      webPreferences: {
        preload: join(app.getAppPath(), "stone-preload.js"),
        // It records, also when something covers it.
        backgroundThrottling: false,
      },
    })
    this.window.setAlwaysOnTop(true, "screen-saver")
    const everywhere = { visibleOnFullScreen: true, skipTransformProcessType: true }
    this.window.setVisibleOnAllWorkspaces(true, everywhere)
    const { ipc } = this.window.webContents
    ipc.on("dragStart", (_, from: Point) => {
      this.grip = { x: this.middle.x - from.x, y: this.middle.y - from.y }
    })
    ipc.on("dragMove", () => this.drag())
    ipc.on("dragEnd", () => this.drop())
    // Everything around the stone belongs to what is behind it.
    if (process.platform === "darwin") {
      const letThrough = (through: boolean) => this.window.setIgnoreMouseEvents(through, { forward: true })
      letThrough(true)
      ipc.on("hover", (_, over: boolean) => {
        letThrough(!over)
        this.over = over
        this.pointed(over && this.window.isVisible())
      })
      // The page doesn't notice, and says that the pointer is where it was.
      this.window.on("show", () => this.pointed(this.over))
      this.window.on("hide", () => this.pointed(false))
      ipc.on("rehearsed", () => {
        this.rehearsing = false
        this.update()
        this.window.setOpacity(1)
      })
    } else ipc.on("touchable", (_, shapes: Rect[]) => this.window.setShape(shapes.map(widen)))
    this.window.webContents.on("did-finish-load", () => this.place())
    for (const event of ["display-metrics-changed", "display-added", "display-removed"] as const) {
      screen.on(event as "display-added", () => this.place())
    }
    void this.window.loadURL(url)
  }

  show(view: StoneView): void {
    this.view = view
    this.update()
  }

  update(): void {
    // While quitting, when a take has just been written.
    if (this.window.isDestroyed()) return
    this.window.webContents.send("state", {
      view: this.view,
      size: this.showsWords() ? this.prefs.get().size : "minimal",
      showsWords: this.showsWords(),
      free: this.free(),
      rehearsing: this.rehearsing,
    } satisfies StoneState)
    const wanted = this.rehearsing || this.prefs.get().alwaysShown || this.view.kind !== "rest"
    if (wanted && !this.window.isVisible()) this.window.showInactive()
    if (!wanted && this.window.isVisible()) this.window.hide()
  }

  private place(): void {
    if (this.grip) return
    const { place } = this.prefs.get()
    const displays = screen.getAllDisplays()
    const display = displays.find(({ id }) => id === place?.display)
    const { x, y, width, height } = reach(display ?? screen.getPrimaryDisplay())
    const at = (display && place) ?? { x: 0.5, y: 1 }
    this.moveTo({ x: Math.round(x + at.x * width), y: Math.round(y + at.y * height) })
    this.update()
  }

  private drag(): void {
    if (!this.grip) return
    const pointer = screen.getCursorScreenPoint()
    const { x, y, width, height } = reach(screen.getDisplayNearestPoint(pointer))
    this.moveTo({
      x: clamp(pointer.x + this.grip.x, x, x + width),
      y: clamp(pointer.y + this.grip.y, y, y + height),
    })
  }

  private drop(): void {
    this.drag()
    this.grip = null
    const display = screen.getDisplayNearestPoint(this.middle)
    const { x, y, width, height } = reach(display)
    this.prefs.set({
      place: { display: display.id, x: (this.middle.x - x) / width, y: (this.middle.y - y) / height },
    })
  }

  private moveTo(middle: Point): void {
    this.middle = middle
    this.window.setBounds({ x: middle.x - WIDTH / 2, y: middle.y - HEIGHT / 2, width: WIDTH, height: HEIGHT })
  }

  /** Where the page may draw. */
  private free(): Rect {
    const { x, y, width, height } = screen.getDisplayNearestPoint(this.middle).workArea
    return { x: x - this.middle.x + AIR, y: y - this.middle.y + AIR, width: width - 2 * AIR, height: height - 2 * AIR }
  }
}

/** Where the middle of the stone can be. */
function reach({ workArea: { x, y, width, height } }: Display): Rectangle {
  return { x: x + EDGE.x, y: y + EDGE.y, width: width - 2 * EDGE.x, height: height - 2 * EDGE.y }
}

const widen = ({ x, y, width, height }: Rect): Rectangle => ({
  x: Math.floor(x) - MARGIN,
  y: Math.floor(y) - MARGIN,
  width: Math.ceil(width) + 2 * MARGIN,
  height: Math.ceil(height) + 2 * MARGIN,
})
