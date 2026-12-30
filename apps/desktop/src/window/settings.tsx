import { describeAllowance } from "@sooth/client/allowance"
import type { LiveSettings } from "@sooth/client/live-settings"
import { SOURCE_URL, sourceVersion } from "@sooth/protocol"
import { useSession } from "@sooth/web/account"
import { Icon } from "@sooth/web/icon"
import { ButtonRow, Group, LinkRow } from "@sooth/web/row"
import { Choice, Choices, Devices } from "@sooth/web/settings"
import { Screen, useBusy } from "@sooth/web/ui"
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
      <Group title="This computer">
        <ShortcutSetting />
        <Choice
          icon="stone"
          name="The stone"
          options={SHOWN}
          value={prefs.alwaysShown ? "always" : "talking"}
          onChange={(value) => sooth.setPrefs({ alwaysShown: value === "always" })}
        />
        <label className="row">
          <Icon name="power" />
          <input
            className="unseen"
            type="checkbox"
            checked={openAtLogin}
            onChange={(event) => sooth.setOpenAtLogin(event.target.checked)}
          />
          <span className="name">Open Sooth when you log in</span>
          <span className="value" aria-hidden="true">
            {openAtLogin ? "On" : "Off"}
          </span>
        </label>
      </Group>
    </>
  )
}

function SignOut({ email }: { email?: string }) {
  const [busy, run] = useBusy()
  return (
    <ButtonRow icon="leave" name="Sign out" about={email} disabled={busy} onClick={() => run(() => sooth.signOut())} />
  )
}

/** For when the server can't be reached, with why. */
export function SettingsOffline({ children }: { children: ReactNode }) {
  return (
    <Screen title="Settings" hideTitle>
      <ThisComputer />
      <Group title="Account">
        {children}
        <SignOut />
      </Group>
    </Screen>
  )
}

export function SettingsScreen({ live }: { live: LiveSettings }) {
  const { me } = useSession()
  const { version } = useDesktop()
  return (
    <Screen title="Settings" hideTitle>
      <ThisComputer />
      <Choices live={live} />
      <Group title="Devices">
        <Devices />
      </Group>
      <Group title="Usage and privacy">
        <LinkRow icon="usage" name="Usage" about={me.free && describeAllowance(me.free)} href="/usage" />
        <ButtonRow icon="eye" name="Who can see what" onClick={() => sooth.openWeb("/transparency")} />
        <ButtonRow icon="lock" name="Privacy policy" onClick={() => sooth.openWeb("/privacy")} />
        <ButtonRow
          icon="code"
          name="The code"
          about={source ? `This is Sooth ${version}, made from ${source.short}.` : `This is Sooth ${version}.`}
          onClick={() => sooth.openWeb(source?.url ?? SOURCE_URL)}
        />
      </Group>
      <Group title="Account">
        <ButtonRow icon="browser" name="More settings on the web" onClick={() => sooth.openWeb("/settings")} />
        <SignOut email={me.email} />
      </Group>
    </Screen>
  )
}
