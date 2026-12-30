import type { LiveSettings } from "@sooth/client/live-settings"
import { SOURCE_URL, sourceVersion } from "@sooth/protocol"
import { useSession } from "@sooth/web/account"
import { Icon } from "@sooth/web/icon"
import { ButtonRow, Group } from "@sooth/web/row"
import { Choice, Choices, Devices, SettingsList, UsageRow } from "@sooth/web/settings"
import { useBusy } from "@sooth/web/ui"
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
  )
}

function SignOut({ email }: { email?: string }) {
  const [busy, run] = useBusy()
  return (
    <Group title="Signing out">
      <ButtonRow
        icon="leave"
        name="Sign out"
        about={email}
        disabled={busy}
        onClick={() => run(() => sooth.signOut())}
      />
    </Group>
  )
}

/** For when the server can't be reached, with why. */
export function SettingsOffline({ children }: { children: ReactNode }) {
  return (
    <SettingsList>
      <SetUp />
      <section className="group inset">{children}</section>
      <ThisComputer />
      <SignOut />
    </SettingsList>
  )
}

export function SettingsScreen({ live }: { live: LiveSettings }) {
  const { me } = useSession()
  const { version } = useDesktop()
  return (
    <SettingsList>
      <SetUp />
      <Group title="How Sooth writes">
        <Choices live={live} />
        <UsageRow free={me.free} />
      </Group>
      <ThisComputer />
      <Group title="Recovery key and passkeys">
        <ButtonRow icon="key" name="Recovery key and passkeys" onClick={() => sooth.openWeb("/settings")} />
      </Group>
      <Group title="Devices">
        <Devices />
      </Group>
      <Group title="Privacy">
        <ButtonRow icon="eye" name="Who can see what" onClick={() => sooth.openWeb("/transparency")} />
        <ButtonRow icon="lock" name="Privacy policy" onClick={() => sooth.openWeb("/privacy")} />
        <ButtonRow
          icon="code"
          name="The code"
          about={source ? `This is Sooth ${version}, made from ${source.short}.` : `This is Sooth ${version}.`}
          onClick={() => sooth.openWeb(source?.url ?? SOURCE_URL)}
        />
      </Group>
      <SignOut email={me.email} />
      <Group title="Deleting your account">
        <ButtonRow icon="trash" name="Delete account" onClick={() => sooth.openWeb("/delete-account")} />
      </Group>
    </SettingsList>
  )
}
