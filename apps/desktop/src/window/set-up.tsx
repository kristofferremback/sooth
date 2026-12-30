import { OpenableRow } from "@sooth/web/row"
import { Beginning } from "@sooth/web/takes"
import { useEffect } from "react"
import { Keys, sooth, useDesktop } from "./desktop"

/** What the system has to allow first. Gone when it does. */
export function SetUp() {
  const { allowed, platform } = useDesktop()
  if (allowed.microphone && allowed.typing) return null
  return (
    <section className="setup" aria-label="Before you can dictate">
      <ul>
        {!allowed.microphone && (
          <li>
            <h2>Let Sooth hear you</h2>
            <p>It only listens while you dictate.</p>
            <button className="primary" onClick={() => sooth.allow("microphone")}>
              Allow the microphone
            </button>
          </li>
        )}
        {!allowed.typing && platform === "mac" && (
          <li>
            <h2>Let Sooth type for you</h2>
            <p>
              Your Mac calls this Accessibility. Sooth uses it to notice your shortcut, to put the text where your
              cursor is, and to read names on the screen while you dictate. Turn on Sooth in the list that opens.
            </p>
            <button className="primary" onClick={() => sooth.allow("typing")}>
              Open System Settings
            </button>
          </li>
        )}
        {!allowed.typing && platform === "linux" && (
          <li>
            <h2>Sooth can’t type here</h2>
            <p>It needs an X11 session. You can still click the stone and talk, and paste the text yourself.</p>
          </li>
        )}
      </ul>
    </section>
  )
}

/** Nothing but the stone works in a session without X11. */
const useHasShortcut = () => {
  const { allowed, platform } = useDesktop()
  return allowed.typing || platform === "mac"
}

function HowToTalk() {
  const { prefs } = useDesktop()
  if (!useHasShortcut()) return <p>Click the stone and talk, then click the checkmark.</p>
  return (
    <>
      <p>
        Hold <Keys shortcut={prefs.shortcut} /> and talk. Let go, and the text lands where your cursor is.
      </p>
      <p>For something longer, press it twice, and once more when you’re done. Or click the stone.</p>
    </>
  )
}

export function NoTakes() {
  return (
    <Beginning>
      <HowToTalk />
    </Beginning>
  )
}

export function ShortcutSetting() {
  const { capturing, prefs } = useDesktop()
  const stop = () => sooth.capture(false)
  useEffect(() => stop, [])
  useEffect(() => {
    if (!capturing) return
    // It keeps the shortcut, and would close the row as well.
    const escape = (event: KeyboardEvent) => event.key === "Escape" && event.stopPropagation()
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [capturing])
  if (!useHasShortcut()) return null
  return (
    <OpenableRow icon="keyboard" name="Shortcut" value={<Keys shortcut={prefs.shortcut} />} onClose={stop}>
      <HowToTalk />
      {capturing && <p role="status">Hold the keys you want, then let go. Esc keeps the one you have.</p>}
      <button className="tool" onClick={() => sooth.capture(!capturing)}>
        {capturing ? "Keep the one you have" : "Change the shortcut"}
      </button>
      {!prefs.shortcut.key && prefs.shortcut.modifiers.length === 1 && (
        <p className="quiet">Sooth also hears this key when you use it for something else.</p>
      )}
    </OpenableRow>
  )
}
