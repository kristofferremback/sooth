import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { app } from "electron"
import { writeFile } from "./files"

/** For the start with the computer, when nobody asked for the window. */
const QUIETLY = "--quietly"

const autostart = () => join(app.getPath("appData"), "autostart", "sooth.desktop")

export function opensAtLogin(): boolean {
  return process.platform === "darwin" ? app.getLoginItemSettings().openAtLogin : existsSync(autostart())
}

export function setOpensAtLogin(on: boolean): void {
  if (process.platform === "darwin") return app.setLoginItemSettings({ openAtLogin: on })
  if (!on) return rmSync(autostart(), { force: true })
  writeFile(autostart(), `[Desktop Entry]\nType=Application\nName=Sooth\nExec="${process.execPath}" ${QUIETLY}\n`)
}

export const startedQuietly = () =>
  process.argv.includes(QUIETLY) || (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin)
