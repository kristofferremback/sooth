import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { dirname, join } from "node:path"

const UNIT = "sooth-gateway.service"
const LABEL = "build.seer.sooth-gateway"

/** How to start this program again: compiled it is one file, and otherwise Bun runs it. */
const COMMAND = [process.execPath, ...(Bun.main.startsWith("/$bunfs/") ? [] : [Bun.main]), "serve"]
/** What starts it knows nothing of where Homebrew puts ffmpeg. */
const ENVIRONMENT = {
  PATH: process.env.PATH ?? "",
  ...(process.env.SOOTH_GATEWAY_DIR && { SOOTH_GATEWAY_DIR: process.env.SOOTH_GATEWAY_DIR }),
}

/** Not every Linux has a systemd to keep it running. */
export const isPossible = () =>
  process.platform === "darwin" || (!!Bun.which("systemctl") && succeeds("systemctl", "--user", "show-environment"))

/** Has the system run the gateway from now on, also after a restart. */
export function start(): void {
  if (process.platform === "darwin") return startOnMac()
  const environment = Object.entries(ENVIRONMENT).map(([name, value]) => `Environment="${name}=${value}"`)
  write(
    unitPath(),
    `[Unit]
Description=Sooth gateway
After=network-online.target

[Service]
ExecStart=${COMMAND.map((part) => `"${part}"`).join(" ")}
${environment.join("\n")}
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`,
  )
  run("systemctl", "--user", "daemon-reload")
  run("systemctl", "--user", "enable", UNIT)
  run("systemctl", "--user", "restart", UNIT)
  // Without it, it only runs while its user is signed in. Some systems want an administrator for that.
  if (!succeeds("loginctl", "enable-linger")) {
    console.log("It stops when you sign out. To keep it running, run: sudo loginctl enable-linger $USER")
  }
}

export function stop(): void {
  if (process.platform === "darwin") {
    succeeds("launchctl", "bootout", `gui/${userInfo().uid}/${LABEL}`)
    rmSync(plistPath(), { force: true })
    return
  }
  run("systemctl", "--user", "disable", "--now", UNIT)
  rmSync(unitPath(), { force: true })
}

const unitPath = () => join(homedir(), ".config", "systemd", "user", UNIT)
const plistPath = () => join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`)

function startOnMac(): void {
  const string = (text: string) => `<string>${Bun.escapeHTML(text)}</string>`
  const log = join(homedir(), "Library", "Logs", "sooth-gateway.log")
  const environment = Object.entries(ENVIRONMENT).map(([name, value]) => `<key>${name}</key>${string(value)}`)
  write(
    plistPath(),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${string(LABEL)}
<key>ProgramArguments</key><array>${COMMAND.map(string).join("")}</array>
<key>EnvironmentVariables</key><dict>${environment.join("")}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardOutPath</key>${string(log)}
<key>StandardErrorPath</key>${string(log)}
</dict></plist>
`,
  )
  const domain = `gui/${userInfo().uid}`
  succeeds("launchctl", "bootout", `${domain}/${LABEL}`)
  // The one that was running takes a moment to go, and until then there is no room for this one.
  for (let tries = 0; tries < 20; tries++) {
    if (succeeds("launchctl", "bootstrap", domain, plistPath())) return
    Bun.sleepSync(500)
  }
  run("launchctl", "bootstrap", domain, plistPath())
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function run(...command: string[]): void {
  const { success, stderr } = Bun.spawnSync(command)
  if (!success) throw new Error(`\`${command.join(" ")}\` failed: ${stderr.toString().trim()}`)
}

const succeeds = (...command: string[]) => Bun.spawnSync(command, { stderr: "ignore" }).success
