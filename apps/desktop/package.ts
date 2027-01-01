import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses"
import { packager } from "@electron/packager"

const DIST = join(import.meta.dir, "dist")
const OUT = join(import.meta.dir, "out")
const { version } = await Bun.file(join(DIST, "package.json")).json()
const isMac = process.platform === "darwin"

/** The app with Electron, from what build.ts made. */
async function packageApp(icon: string): Promise<string> {
  const [folder] = await packager({
    dir: DIST,
    out: OUT,
    overwrite: true,
    prune: false,
    asar: true,
    executableName: isMac ? "Sooth" : "sooth",
    // They have to be files of their own to be started and loaded.
    extraResource: isMac ? [join(DIST, "sooth-helper"), join(DIST, "sooth-panel.node")] : join(DIST, "sooth-helper"),
    ignore: /^\/sooth-(helper|panel\.node)$/,
    appBundleId: "build.seer.sooth",
    appCategoryType: "public.app-category.productivity",
    icon,
    extendInfo: {
      // It lives in the menu bar.
      LSUIElement: true,
      NSMicrophoneUsageDescription: "Sooth writes down what you say while you dictate.",
    },
  })
  // Any other program could make it run its own code otherwise, with the microphone and all else Sooth is allowed.
  await flipFuses(join(folder!, isMac ? "Sooth.app" : "sooth"), {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    resetAdHocDarwinSignature: isMac,
  })
  return folder!
}

/** An icon file for macOS holds the same PNG after two headers. */
async function macIcon(folder: string): Promise<string> {
  const png = Buffer.from(await Bun.file(join(DIST, "icon.png")).arrayBuffer())
  const header = (type: string, size: number) => {
    const bytes = Buffer.alloc(8)
    bytes.write(type, "latin1")
    bytes.writeUInt32BE(size, 4)
    return bytes
  }
  const path = join(folder, "icon.icns")
  await Bun.write(path, Buffer.concat([header("icns", png.length + 16), header("ic10", png.length + 8), png]))
  return path
}

/** For Debian and Ubuntu. A plain archive wouldn't do, as Chromium's sandbox has to belong to root. */
async function debianPackage(app: string, folder: string): Promise<void> {
  const root = join(folder, "root")
  await cp(app, join(root, "opt/sooth"), { recursive: true })
  // Bun's own chmod leaves out the bit that this is about.
  await Bun.$`chmod 4755 ${join(root, "opt/sooth/chrome-sandbox")}`
  await cp(join(DIST, "icon.png"), join(root, "usr/share/icons/hicolor/1024x1024/apps/sooth.png"))
  await mkdir(join(root, "usr/bin"))
  await symlink("/opt/sooth/sooth", join(root, "usr/bin/sooth"))
  await Bun.write(
    join(root, "usr/share/applications/sooth.desktop"),
    `[Desktop Entry]
Type=Application
Name=Sooth
Comment=Transcription with a cute rock
Exec=/opt/sooth/sooth
Icon=sooth
Categories=Utility;
StartupWMClass=sooth
`,
  )
  const architecture = process.arch === "x64" ? "amd64" : process.arch
  await Bun.write(
    join(root, "DEBIAN/control"),
    `Package: sooth
Version: ${version}
Architecture: ${architecture}
Maintainer: Sooth <sooth@seer.build>
Depends: libgtk-3-0t64 | libgtk-3-0, libnss3, libnotify4, libxss1, libxtst6, libxi6, libatspi2.0-0t64 | libatspi2.0-0, libsecret-1-0, xdg-utils
Section: utils
Priority: optional
Homepage: https://sooth.seer.build
Description: Transcription with a cute rock
 Hold a shortcut, talk, and the text is written where the cursor is.
`,
  )
  await Bun.$`dpkg-deb --root-owner-group --build ${root} ${join(OUT, `sooth_${version}_${architecture}.deb`)}`
}

const folder = await mkdtemp(join(tmpdir(), "sooth-package-"))
try {
  if (isMac) await packageApp(await macIcon(folder))
  else await debianPackage(await packageApp(join(DIST, "icon.png")), folder)
} finally {
  await rm(folder, { recursive: true, force: true })
}
