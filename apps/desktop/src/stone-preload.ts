import { contextBridge, ipcRenderer } from "electron"
import type { StoneBridge, StoneState } from "./shared"

const send =
  (name: string) =>
  (...args: unknown[]) =>
    ipcRenderer.send(name, ...args)

contextBridge.exposeInMainWorld("sooth", {
  onState: (listener) => ipcRenderer.on("state", (_, state: StoneState) => listener(state)),
  onMicrophone: (listener) => ipcRenderer.on("microphone", (_, take: number | null) => listener(take)),
  press: send("press"),
  dragStart: send("dragStart"),
  dragMove: send("dragMove"),
  dragEnd: send("dragEnd"),
  audio: send("audio"),
  audioEnded: send("audioEnded"),
  silenced: send("silenced"),
  touchable: send("touchable"),
  rehearsed: send("rehearsed"),
  hover: send("hover"),
  keepNotice: send("keepNotice"),
} satisfies StoneBridge)
