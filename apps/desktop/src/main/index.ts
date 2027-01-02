import { join } from "node:path"
import { TakeError } from "@sooth/client"
import { hearWith } from "@sooth/client/hear"
import {
  app,
  autoUpdater,
  clipboard,
  dialog,
  Menu,
  nativeTheme,
  Notification,
  powerMonitor,
  safeStorage,
  shell,
  systemPreferences,
  Tray,
} from "electron"
import {
  describeUpdate,
  microphoneOptions,
  OVERRIDE,
  type DesktopState,
  type Microphones,
  type NewVersion,
  type StoneBridge,
  type StoneSize,
} from "../shared"
import { Account } from "./account"
import { Dictation } from "./dictation"
import { Helper } from "./helper"
import { opensAtLogin, setOpensAtLogin, startedQuietly } from "./login-item"
import { log } from "./log"
import { MainWindow } from "./main-window"
import { prepareNewVersion, watchForNewVersion } from "./new-version"
import { guardPages, PAGES, registerScheme, servePages } from "./pages"
import { PrefsFile } from "./prefs"
import { Press } from "./press"
import { StoneWindow } from "./stone-window"
import { typingListOf } from "./typing-list"

const SERVER = process.env.SOOTH_SERVER ?? "https://sooth.seer.build"
const isMac = process.platform === "darwin"
/** How long quitting waits for the server to have every take. */
const QUIT_WITHIN_MS = 10_000
const NEXT_SIZE: Record<StoneSize, StoneSize> = { minimal: "small", small: "full", full: "minimal" }

// Only there can a window choose its place and see keys that aren't meant for it.
if (process.platform === "linux") app.commandLine.appendSwitch("ozone-platform", "x11")
// The shortcut is no click, and the stone records after it all the same.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required")
registerScheme()

if (app.requestSingleInstanceLock()) void app.whenReady().then(start)
else app.quit()

function start(): void {
  if (isMac && app.isPackaged && !app.isInApplicationsFolder() && moved()) return
  nativeTheme.themeSource = "dark"
  // A Linux desktop without a keyring keeps the key as the command line program does: in a file only its user can read.
  if (process.platform === "linux") safeStorage.setUsePlainTextEncryption(true)
  const file = (name: string) => join(app.getPath("userData"), name)

  const prefs = new PrefsFile(file("prefs.json"), () => {
    showMenu()
    changed()
  })
  const account = new Account(SERVER, file("account"), changed, (url) => void shell.openExternal(url))
  servePages(
    SERVER,
    () => account.token,
    async () => (await account.live)?.settings.getGateway() ?? null,
  )
  // Before there is any.
  app.on("web-contents-created", (_, contents) => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.on("will-navigate", (event) => {
      if (!event.url.startsWith(`${PAGES}/`)) event.preventDefault()
    })
  })

  let newVersion: NewVersion | null = null
  let microphones: Microphones = { names: [], usual: null }
  let typing = false
  const typingList = typingListOf(process.getSystemVersion())
  let capturing = false
  const microphone = () => (isMac ? systemPreferences.getMediaAccessStatus("microphone") : "granted")
  const state = (): DesktopState => ({
    platform: isMac ? "mac" : "linux",
    version: app.getVersion(),
    newVersion,
    server: SERVER,
    account: account.signedIn,
    linking: account.linking,
    linkProblem: account.linkProblem,
    allowed: { microphone: microphone() === "granted", typing },
    typingList,
    prefs: prefs.get(),
    microphones,
    openAtLogin: opensAtLogin(),
    capturing,
  })
  function changed(): void {
    main.send(state())
    stone.update()
  }

  let asked = false
  const allow = async (what: "microphone" | "typing") => {
    if (what === "typing") {
      // Asking puts Sooth where someone can allow it. Older Macs then offer to open that, but maybe only once.
      if (!asked) helper.ask()
      if (asked || typingList === OVERRIDE) openPrivacySettings("Accessibility")
      asked = true
      return
    }
    if (microphone() === "not-determined") await systemPreferences.askForMediaAccess("microphone")
    else openPrivacySettings("Microphone")
    changed()
  }
  const capture = (on: boolean) => {
    capturing = on
    helper.capture(on)
    changed()
  }
  const openWeb = (path: string) => void shell.openExternal(new URL(path, SERVER).href)
  let hearing: AbortController | null = null
  const main = new MainWindow(
    {
      state: async () => state(),
      // From the browser, back to what Sooth still needs from them.
      signIn: () => void account.signIn().then((done) => done && main.open()),
      openLink: () => account.reopenLink(),
      cancelSignIn: () => account.cancelSignIn(),
      signOut: () => account.signOut(),
      lost: account.lost,
      addKey: (recoveryKey) => account.addKey(recoveryKey),
      allow: (what) => void allow(what),
      capture,
      setPrefs: (patch) => prefs.set(patch),
      setOpenAtLogin(on) {
        setOpensAtLogin(on)
        changed()
      },
      openWeb,
      async hear(pcm, options) {
        hearing = new AbortController()
        const { signal } = hearing
        try {
          return { result: await hearWith((await account.live!).models)(pcm, options, signal) }
        } catch (error) {
          if (!(error instanceof TakeError)) throw error
          const { code, message, gateway } = error
          return { error: { code, message, gateway } }
        }
      },
      stopHearing: () => hearing?.abort(),
      update,
    },
    // Someone may come back from the system's settings.
    changed,
    () => capturing && capture(false),
  )

  const stone = new StoneWindow(
    prefs,
    () => account.showsWords,
    (atStone) => helper.point(atStone),
    `${PAGES}/stone/index.html`,
  )
  // It has to be there already. See helper/mac/panel.m.
  if (isMac) process.dlopen({ exports: {} }, builtPath("sooth-panel.node"))
  const page = stone.window.webContents
  guardPages(page)

  /** Nothing else keeps them, and a click on one that is gone does nothing. */
  const notifications = new Set<Notification>()
  const notify = (title: string, body: string, clicked: () => void) => {
    const notification = new Notification({ title, body })
    notifications.add(notification)
    notification.on("click", clicked)
    notification.on("close", () => notifications.delete(notification))
    notification.show()
  }
  const dictation: Dictation = new Dictation({
    show: (view) => stone.show(view),
    microphone: (take) => page.send("microphone", take, prefs.get().microphone),
    microphoneAllowed: () => (microphone() === "not-determined" ? "ask" : microphone() === "granted"),
    askForMicrophone: () => void allow("microphone"),
    account: () => account.live,
    shortcutReleased: () => press.released(),
    prefs: prefs.get,
    read: (withTexts, withinMs) => helper.read(withTexts, withinMs),
    mayType: () => typing || !isMac,
    paste: (text) => helper.paste(text),
    async copied() {
      await helper.clipboardIsBack()
      return clipboard.readText()
    },
    copy: (text) => clipboard.writeText(text),
    notify: (text) => notify("Your text is ready", "Click to copy it.", () => clipboard.writeText(text)),
    openWindow: (path) => main.open(path),
  })
  const press = new Press(dictation)
  const helper = new Helper(
    [process.env.SOOTH_HELPER ?? builtPath("sooth-helper")],
    {
      down: (at) => press.down(at),
      up: (at) => press.up(at),
      other: (at) => press.other(at),
      captured(shortcut) {
        if (shortcut) {
          prefs.set({ shortcut })
          helper.watch(shortcut)
        }
        capture(false)
      },
      allowed(allowed) {
        typing = allowed
        // Nobody tells any more when the keys are let go.
        if (!allowed) press.up(Infinity)
        changed()
      },
    },
    prefs.get().shortcut,
  )

  page.ipc.on("press", (_, what: Parameters<StoneBridge["press"]>[0]) => {
    if (what === "size") {
      if (account.showsWords) prefs.set({ size: NEXT_SIZE[prefs.get().size] })
    } else if (what === "settings") main.open("/app/settings")
    else dictation[what]()
  })
  page.ipc.on("audio", (_, take: number, pcm: ArrayBuffer) => dictation.audio(take, new Uint8Array(pcm)))
  page.ipc.on("audioEnded", (_, take: number, error: string | null) => dictation.audioEnded(take, error))
  page.ipc.on("silenced", (_, take: number, silenced: boolean) => dictation.silenced(take, silenced))
  page.ipc.on("missing", (_, take: number, isMissing: boolean) => dictation.missing(take, isMissing))
  page.ipc.on("microphones", (_, found: Microphones) => {
    microphones = found
    showMenu()
    changed()
  })
  page.ipc.on("keepNotice", (_, keep: boolean) => dictation.keepNotice(keep))
  page.on("render-process-gone", (_, { reason }) => {
    log("The stone", { code: reason })
    dictation.microphoneGone(reason)
    page.reload()
  })

  powerMonitor.on("suspend", () => dictation.finish())
  powerMonitor.on("lock-screen", () => dictation.setLocked(true))
  powerMonitor.on("unlock-screen", () => dictation.setLocked(false))
  powerMonitor.on("resume", () => account.wake())

  const icon = join(app.getAppPath(), isMac ? "trayTemplate.png" : "tray.png")
  const tray = new Tray(icon)
  tray.setToolTip("Sooth")
  const showMenu = () =>
    tray.setContextMenu(
      Menu.buildFromTemplate([
        ...(newVersion ? [{ label: describeUpdate(newVersion), click: update }] : []),
        { label: "History", click: () => main.open("/app") },
        { label: "Words", click: () => main.open("/app/words") },
        {
          label: "Microphone",
          submenu: microphoneOptions(prefs.get().microphone, microphones).map(({ id, name, description }) => ({
            label: description ? `${name} (${description})` : name,
            type: "radio",
            checked: id === (prefs.get().microphone ?? ""),
            click: () => prefs.set({ microphone: id || null }),
          })),
        },
        { label: "Settings", click: () => main.open("/app/settings") },
        { type: "separator" },
        { label: "Quit Sooth", click: () => app.quit() },
      ]),
    )
  showMenu()
  watchForNewVersion(SERVER, app.getVersion(), async (version) => {
    // Linux has to ask for a password, and a Mac that couldn't do it the last time can't now.
    const updatesItself = isMac && app.isPackaged && prefs.get().triedVersion !== version
    const ready =
      updatesItself &&
      (await prepareNewVersion(SERVER).then(
        () => true,
        (error: unknown) => (log("Getting the new version", error), false),
      ))
    // The one that is here already still takes this one's place.
    if (newVersion?.ready && !ready) return false
    newVersion = { version, ready }
    showMenu()
    changed()
    if (prefs.get().toldVersion !== version) {
      prefs.set({ toldVersion: version })
      notify(`Sooth ${version} is out`, ready ? "Click to restart with it." : "Click to get it.", update)
    }
    return ready || !updatesItself
  })
  // Without it the usual keys, such as the one for pasting, do nothing in the window.
  const view = { label: "View", submenu: (["resetZoom", "zoomIn", "zoomOut"] as const).map((role) => ({ role })) }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, view, { role: "windowMenu" }]),
  )

  app.on("second-instance", () => main.open())
  app.on("activate", () => main.open())
  // It lives in the menu bar.
  app.on("window-all-closed", () => {})

  let restarting = false
  function restart(): void {
    restarting = true
    app.quit()
  }
  function update(): void {
    if (newVersion?.ready) restart()
    else openWeb("/download")
  }

  let quitting: "no" | "asked" | "now" = "no"
  app.on("before-quit", (event) => {
    if (quitting === "now") return
    event.preventDefault()
    if (quitting === "asked") return
    quitting = "asked"
    // No text waits any longer for the keys to be let go.
    press.up(Infinity)
    dictation.finish()
    const late = new Promise<false>((resolve) => setTimeout(() => resolve(false), QUIT_WITHIN_MS))
    const settled = dictation.settled().then(() => true)
    void Promise.race([settled, late]).then(async (settled) => {
      if (!settled && !(await losesRecording())) {
        restarting = false
        quitting = "no"
        return
      }
      quitting = "now"
      if (restarting) prefs.set({ triedVersion: newVersion!.version })
      if (newVersion?.ready) account.handOver()
      helper.stop()
      // Electron forgets about quitting when that is asked for again before this event is over.
      setImmediate(() => (restarting ? autoUpdater.quitAndInstall() : app.quit()))
    })
  })

  if (!startedQuietly() || !account.signedIn) main.open()
}

/** Next to the app's own program, or where it was built. */
const builtPath = (name: string) => join(app.isPackaged ? process.resourcesPath : app.getAppPath(), name)

function openPrivacySettings(pane: "Microphone" | "Accessibility"): void {
  void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${pane}`)
}

/** Whether they quit all the same. */
async function losesRecording(): Promise<boolean> {
  app.focus({ steal: true })
  const { response } = await dialog.showMessageBox({
    message: "Your last recording isn’t saved yet",
    detail: "Sooth hasn’t been able to send it. Leave Sooth open and it keeps trying, or quit and lose the recording.",
    buttons: ["Leave Sooth open", "Quit and lose it"],
    defaultId: 0,
    cancelId: 0,
  })
  return response === 1
}

/** macOS ties what it allows to where the app is, and runs a freshly downloaded one from a place that changes. */
function moved(): boolean {
  const choice = dialog.showMessageBoxSync({
    message: "Move Sooth to your Applications folder?",
    detail: "Your Mac forgets what you allow Sooth to do when it runs from anywhere else.",
    buttons: ["Move and reopen", "Not now"],
    defaultId: 0,
    cancelId: 1,
  })
  return choice === 0 && app.moveToApplicationsFolder()
}
