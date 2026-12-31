import { expect, setDefaultTimeout, test } from "bun:test"
import { Computer } from "./computer"
import { until } from "./until"

/** The app once more, with a higher version. Only a Mac that these tests may change has one. */
const { SOOTH_APP, NEWER_SOOTH } = process.env

setDefaultTimeout(180_000)

const installed = async () =>
  (await Bun.$`defaults read ${SOOTH_APP}/Contents/Info CFBundleShortVersionString`.nothrow().text()).trim()
const running = async () => (await Bun.$`pgrep -x Sooth`.nothrow().quiet()).exitCode === 0

test.if(!!NEWER_SOOTH).each(["restarts", "quits"])(
  "should become the newer version when someone %s it, and still know who is signed in and be allowed to type",
  async (how) => {
    const older = await installed()
    await Bun.$`rm -rf /tmp/older.app && ditto ${SOOTH_APP} /tmp/older.app`
    const computer = await Computer.start("99.0.0", NEWER_SOOTH)
    await computer.signIn(await computer.server.createUser())
    const window = await computer.window()
    await until(async () => (await computer.state()).newVersion, "the newer version to be here", 60_000)
    expect(await computer.state()).toMatchObject({ version: older, newVersion: { version: "99.0.0", ready: true } })
    expect((await computer.state()).allowed.typing).toBe(true)
    await window.see("Sooth 99.0.0 is out")
    if (how === "restarts") await window.press("Restart to update")
    else await computer.quit()
    await until(async () => (await installed()) === "99.0.0", "the newer version to be in its place", 60_000)
    if (how === "restarts") {
      // macOS opens it, as it would for anyone.
      await until(running, "it to open", 30_000)
      await Bun.$`pkill -x Sooth`.nothrow()
      await until(async () => !(await running()), "it to close", 20_000)
    }

    await computer.open()
    expect(await computer.state()).toMatchObject({ version: "99.0.0", newVersion: null })
    await until(async () => (await computer.state()).allowed.typing, "it to be allowed to type")
    expect((await computer.state()).account?.recoveryKey).toBeTruthy()
    await computer.quit()
    await Bun.$`rm -rf ${SOOTH_APP} && mv /tmp/older.app ${SOOTH_APP}`
    // The older one can't use the newer one's.
    await Bun.$`security delete-generic-password -s "Sooth Safe Storage"`.quiet()
  },
)
