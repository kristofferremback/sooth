import { describeAllowance } from "@sooth/client/allowance"
import type { LiveSettings } from "@sooth/client/live-settings"
import { SOURCE_URL, sourceVersion } from "@sooth/protocol"
import { useSession } from "@sooth/web/account"
import { Link } from "@sooth/web/router"
import { Choice, Choices, Devices } from "@sooth/web/settings"
import { Screen, Section, useBusy } from "@sooth/web/ui"
import type { ReactNode } from "react"
import { sooth, useDesktop } from "./desktop"
import { SetUp, ShortcutSetting } from "./set-up"

const SHOWN = [
  { id: "always", name: "Always on the screen", description: "Drag it to where you want it." },
  { id: "talking", name: "Only while you dictate" },
] as const

const source = sourceVersion(process.env.COMMIT!)

/** What isn't about the account, and works without the server. */
function ThisComputer() {
  const { prefs, openAtLogin } = useDesktop()
  return (
    <>
      <SetUp />
      <ShortcutSetting />
      <Choice
        title="The stone"
        options={SHOWN}
        value={prefs.alwaysShown ? "always" : "talking"}
        onChange={(value) => sooth.setPrefs({ alwaysShown: value === "always" })}
      />
      <Section title="Start">
        <label className="option">
          <input
            type="checkbox"
            checked={openAtLogin}
            onChange={(event) => sooth.setOpenAtLogin(event.target.checked)}
          />
          <span>Open Sooth when you log in to this computer</span>
        </label>
      </Section>
    </>
  )
}

function SignOut() {
  const [busy, run] = useBusy()
  return (
    <button className="tool" disabled={busy} onClick={() => run(() => sooth.signOut())}>
      Sign out
    </button>
  )
}

/** For when the server can't be reached, with why. */
export function SettingsOffline({ children }: { children: ReactNode }) {
  return (
    <Screen title="Settings">
      <ThisComputer />
      <Section title="Account">
        {children}
        <SignOut />
      </Section>
    </Screen>
  )
}

export function SettingsScreen({ live }: { live: LiveSettings }) {
  const { me } = useSession()
  const { version } = useDesktop()
  return (
    <Screen title="Settings">
      <ThisComputer />
      <Choices live={live} />
      <Devices />
      <Section title="Usage">
        {me.free && <p>{describeAllowance(me.free)}</p>}
        <div className="tools">
          <Link className="tool" href="/usage">
            See usage
          </Link>
        </div>
      </Section>
      <Section title="Account">
        <p>{me.email}</p>
        <div className="tools">
          <SignOut />
          <button className="tool" onClick={() => sooth.openWeb("/settings")}>
            More settings on the web
          </button>
        </div>
      </Section>
      <Section title="About Sooth">
        <p>
          This is Sooth {version}.{" "}
          {source
            ? `It was made from version ${source.short} of the code.`
            : "It can’t say which code it was made from."}
        </p>
        <div className="tools">
          <button className="tool" onClick={() => sooth.openWeb(source?.url ?? SOURCE_URL)}>
            See the code
          </button>
          <button className="tool" onClick={() => sooth.openWeb("/transparency")}>
            Who can see what
          </button>
          <button className="tool" onClick={() => sooth.openWeb("/privacy")}>
            Privacy policy
          </button>
        </div>
      </Section>
    </Screen>
  )
}
