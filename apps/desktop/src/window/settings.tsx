import type { LiveAccount } from "@sooth/client/live-account"
import { releaseUrl, SOURCE_URL, sourceVersion } from "@sooth/protocol/source"
import { useSession } from "@sooth/web/account"
import { ButtonRow, Group, ToggleRow } from "@sooth/web/row"
import { Choice, Choices, Devices, SettingsList, UsageRow } from "@sooth/web/settings"
import { useBusy } from "@sooth/web/ui"
import type { ReactNode } from "react"
import { microphoneOptions } from "../shared"
import { sooth, useDesktop } from "./desktop"
import { SetUp, ShortcutSetting } from "./set-up"

const SHOWN = [
  { id: "always", name: "Always on the screen", description: "Drag it to where you want it." },
  { id: "talking", name: "Only while you dictate" },
] as const

const source = sourceVersion(process.env.COMMIT!)

/** What isn't about the account, and works without the server. */
function ThisComputer() {
  const { prefs, microphones, openAtLogin, platform } = useDesktop()
  return (
    <Group title="This computer">
      <ShortcutSetting />
      <Choice
        icon="microphone"
        name="Microphone"
        options={microphoneOptions(prefs.microphone, microphones)}
        value={prefs.microphone ?? ""}
        onChange={(name) => sooth.setPrefs({ microphone: name || null })}
      />
      <Choice
        icon="stone"
        name="The stone"
        options={SHOWN}
        value={prefs.alwaysShown ? "always" : "talking"}
        onChange={(value) => sooth.setPrefs({ alwaysShown: value === "always" })}
      />
      <ToggleRow
        icon="screen"
        name="Read the screen"
        about="To spell names as they’re written there, go on with your sentence and change text you’ve selected."
        on={prefs.readScreen}
        change={(readScreen) => sooth.setPrefs({ readScreen })}
      />
      {prefs.readScreen && platform === "mac" && (
        <ToggleRow
          icon="words"
          name="Learn from your corrections"
          about="When you correct a name or a rare word that Sooth wrote, it goes into your words."
          on={prefs.learns}
          change={(learns) => sooth.setPrefs({ learns })}
        />
      )}
      <ToggleRow
        icon="paste"
        name="Paste what you’ve copied"
        about="Where you say “paste here”, without sending it to the server."
        on={prefs.pasteCopied}
        change={(pasteCopied) => sooth.setPrefs({ pasteCopied })}
      />
      <ToggleRow icon="power" name="Open Sooth when you log in" on={openAtLogin} change={sooth.setOpenAtLogin} />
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
      <section className="group hint">{children}</section>
      <ThisComputer />
      <SignOut />
    </SettingsList>
  )
}

export function SettingsScreen({ live }: { live: LiveAccount }) {
  const { me } = useSession()
  const { version } = useDesktop()
  return (
    <SettingsList>
      <SetUp />
      <Group title="How Sooth writes">
        <Choices
          live={live}
          guide={<ButtonRow icon="computer" name="Run your own models" onClick={() => sooth.openWeb("/own-models")} />}
        />
        <UsageRow free={me.free} live={live} />
      </Group>
      <ThisComputer />
      <Group title="Recovery key and passkeys">
        <ButtonRow icon="key" name="Recovery key and passkeys" onClick={() => sooth.openWeb("/app/settings")} />
      </Group>
      <Group title="Devices">
        <Devices />
      </Group>
      <Group title="Privacy">
        <ButtonRow icon="eye" name="Who can see what" onClick={() => sooth.openWeb("/transparency")} />
        <ButtonRow icon="lock" name="Privacy policy" onClick={() => sooth.openWeb("/privacy")} />
        <ButtonRow
          icon="version"
          name="Version"
          value={version}
          onClick={() => sooth.openWeb(releaseUrl(`v${version}`))}
        />
        <ButtonRow
          icon="code"
          name="The code"
          value={source?.short}
          onClick={() => sooth.openWeb(source?.url ?? SOURCE_URL)}
        />
      </Group>
      <SignOut email={me.email} />
      <Group title="Deleting your account">
        <ButtonRow icon="trash" name="Delete account" onClick={() => sooth.openWeb("/app/delete-account")} />
      </Group>
    </SettingsList>
  )
}
