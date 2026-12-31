import { downloadUrl } from "@sooth/protocol"
import type { ReactNode } from "react"
import { Link } from "./router"
import { CopyButton, Screen, Section } from "./ui"

type System = "mac" | "linux" | "android"

/** An iPad says that it is a Mac. */
function thisSystem(): System | null {
  const { userAgent, maxTouchPoints } = navigator
  if (userAgent.includes("Android")) return "android"
  if (userAgent.includes("Macintosh") && maxTouchPoints === 0) return "mac"
  return userAgent.includes("Linux") ? "linux" : null
}

const INSTALL = "curl -fsSL https://sooth.seer.build/install.sh | sh"

function Mac({ button }: { button: string }) {
  return (
    <Section title="Mac">
      <p className="quiet">For Macs with an Apple chip (M1 or later) and macOS 13 or later.</p>
      <p>Run this in Terminal, also to update:</p>
      <p>
        <code className="key">{INSTALL}</code>
      </p>
      <CopyButton text={INSTALL} label="Copy command" look={button} />
      <p>
        It puts the newest Sooth in your Applications folder and opens it. <a href="/install.sh">Read what it does</a>{" "}
        first if you like. After that, Sooth gets new versions by itself.
      </p>
      <p>
        Or <a href={downloadUrl("sooth.dmg")}>download it for Mac</a> yourself. Your Mac then stops it, because Apple
        hasn’t checked it:
      </p>
      <ol className="steps">
        <li>Open the file and drag Sooth to Applications. If you’re updating, quit Sooth first.</li>
        <li>Open Sooth. When your Mac stops it, don’t move it to the trash.</li>
        <li>
          In System Settings, go to <b>Privacy &amp; Security</b>, scroll down, click <b>Open Anyway</b> and confirm.
        </li>
      </ol>
    </Section>
  )
}

function Linux({ button }: { button: string }) {
  return (
    <Section title="Linux">
      <p className="quiet">
        For Ubuntu and Debian on a 64-bit Intel or AMD computer. The shortcut and typing for you need X11, not Wayland.
        If you’re updating, delete the old file before you download.
      </p>
      <a className={button} href={downloadUrl("sooth.deb")}>
        Download for Linux
      </a>
      <ol className="steps">
        <li>
          In the folder with the file, run <b>sudo apt install ./sooth.deb</b>
        </li>
        <li>Open Sooth. If you’re updating, quit it and open it again.</li>
      </ol>
    </Section>
  )
}

const Android = () => (
  <Section title="Android">
    <p>Sooth is on its way to Google Play.</p>
  </Section>
)

const Gateway = () => (
  <Section title="Your own models">
    <p>
      The apps can use a speech model and a text model on a computer of yours instead of Sooth’s.{" "}
      <Link href="/own-models">How to run them</Link>
    </p>
  </Section>
)

const APPS: Record<System, (props: { button: string }) => ReactNode> = { mac: Mac, linux: Linux, android: Android }

/** The one for this computer comes first. */
export function Download() {
  const mine = thisSystem()
  const systems = (Object.keys(APPS) as System[]).sort((a, b) => Number(b === mine) - Number(a === mine))
  return (
    <Screen title="Get Sooth">
      {systems.map((system) => {
        const App = APPS[system]
        return <App key={system} button={system === mine ? "primary" : "tool"} />
      })}
      <Gateway />
    </Screen>
  )
}
