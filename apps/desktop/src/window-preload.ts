import { contextBridge, ipcRenderer } from "electron"
import type { DesktopState, WindowBridge } from "./shared"

const ask =
  (name: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(name, ...args)

contextBridge.exposeInMainWorld("sooth", {
  onState: (listener) => ipcRenderer.on("state", (_, state: DesktopState) => listener(state)),
  state: ask("state"),
  signIn: ask("signIn"),
  openLink: ask("openLink"),
  cancelSignIn: ask("cancelSignIn"),
  signOut: ask("signOut"),
  lost: ask("lost"),
  addKey: ask("addKey"),
  allow: ask("allow"),
  capture: ask("capture"),
  setPrefs: ask("setPrefs"),
  setOpenAtLogin: ask("setOpenAtLogin"),
  openWeb: ask("openWeb"),
  hear: ask("hear"),
  stopHearing: ask("stopHearing"),
  restart: ask("restart"),
} satisfies WindowBridge)
