import { join } from "node:path"
import { app, BrowserWindow } from "electron"
import type { DesktopState, WindowBridge } from "../shared"
import { PAGES } from "./pages"

/** What the page can ask for, by the name of its message. */
type WindowRequests = Omit<WindowBridge, "onState">

/** Recordings, words and settings. It is made when someone opens it, and gone when they close it. */
export class MainWindow {
  private window: BrowserWindow | null = null

  constructor(
    private readonly requests: WindowRequests,
    private readonly focused: () => void,
    /** They look at something else now. */
    private readonly left: () => void,
  ) {}

  open(path?: string): void {
    void app.dock?.show()
    this.left()
    if (!this.window) this.window = this.create(path ?? "/app")
    else if (path) void this.window.loadURL(PAGES + path)
    this.window.show()
    app.focus({ steal: true })
  }

  send(state: DesktopState): void {
    this.window?.webContents.send("state", state)
  }

  private create(path: string): BrowserWindow {
    const window = new BrowserWindow({
      width: 940,
      height: 760,
      minWidth: 420,
      minHeight: 480,
      backgroundColor: "#05070b",
      title: "Sooth",
      // A Mac shows the app's own.
      icon: join(app.getAppPath(), "icon.png"),
      autoHideMenuBar: true,
      // On a Mac only its three buttons are left, which the page makes room for.
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 26, y: 25 },
      webPreferences: { preload: join(app.getAppPath(), "window-preload.js") },
    })
    window.on("focus", this.focused)
    window.on("blur", this.left)
    window.on("closed", () => {
      this.window = null
      this.left()
      app.dock?.hide()
    })
    for (const [name, answer] of Object.entries(this.requests)) {
      window.webContents.ipc.handle(name, (_, ...args) => (answer as (...args: unknown[]) => unknown)(...args))
    }
    void window.loadURL(PAGES + path)
    return window
  }
}
