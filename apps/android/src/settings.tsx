import { describeAllowance } from "@sooth/client/allowance"
import { DEVICE_ICONS, describeDevice } from "@sooth/client/devices"
import type { IconName } from "@sooth/client/icons"
import type { LiveSettings } from "@sooth/client/live-settings"
import type { Device, SettingsPatch } from "@sooth/protocol"
import { CLEANUP_LEVELS, CLEANUP_MODELS, INSTRUCTIONS_MAX_LENGTH, TRANSCRIPTION_MODELS } from "@sooth/protocol/models"
import { SOURCE_URL, sourceVersion } from "@sooth/protocol/source"
import { useEffect, useState } from "react"
import { StyleSheet, View } from "react-native"
import { useConnection, useSettings, type Account } from "./account"
import { Icon } from "./icon"
import NativeSooth, { type SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { Group, Row, UnderRow } from "./row"
import { commit, explain, openWeb, server } from "./server"
import type { SignIn } from "./sign-in"
import { recordings } from "./takes"
import { Button, ConfirmButton, Failure, Field, Loading, Press, Screen, useConfirm, Words } from "./ui"
import { NeedsKey } from "./unlock"

export function SettingsScreen({ state, signIn, unlock }: { state: SoothState; signIn: SignIn; unlock: () => void }) {
  const { account, error, connect } = useConnection()
  return (
    <Screen>
      {account && (account.live || !state.unlocked) ? (
        <>
          <Group>
            {account.live ? (
              <Choices live={account.live.settings} />
            ) : (
              <NeedsKey what="Your settings" unlock={unlock} />
            )}
          </Group>
          <Group>
            <Devices account={account} />
            {account.me.owner && <WebRow icon="invite" name="Invite people" url={`${server}/settings`} />}
          </Group>
        </>
      ) : (
        <Group>{error ? <Failure error={error} retry={connect} /> : <Loading />}</Group>
      )}
      <Group>
        <WebRow icon="eye" name="Who can see what" url={`${server}/transparency`} />
        <WebRow icon="lock" name="Privacy policy" url={`${server}/privacy`} />
        <WebRow icon="code" name="The code" value={version?.short} url={version?.url ?? SOURCE_URL} />
      </Group>
      {account?.me.free && (
        <Words color="quiet" style={styles.allowance}>
          {describeAllowance(account.me.free)}
        </Words>
      )}
      <SignOut email={state.email} unsent={state.unsentTakes} signOut={signIn.signOut} />
      <WebRow icon="trash" name="Delete your account" url={`${server}/delete-account`} />
    </Screen>
  )
}

const version = sourceVersion(commit)

export function SignOut({
  email,
  unsent,
  signOut,
}: {
  email: string | null
  unsent: number
  signOut: () => Promise<void>
}) {
  const { busy, asking, press } = useConfirm({ asks: unsent > 0, action: signOut })
  return (
    <Row
      icon="leave"
      name={busy ? "Signing out" : asking ? `Sign out and lose ${recordings(unsent)}` : "Sign out"}
      value={asking ? null : email}
      danger={asking}
      disabled={busy}
      onPress={press}
      accessibilityLiveRegion="polite"
    />
  )
}

function Choices({ live }: { live: LiveSettings }) {
  const settings = useSettings(live)
  const say = useNotice()
  const [open, setOpen] = useState<string | null>(null)
  const row = (name: string) => ({
    name,
    open: open === name,
    toggle: () => setOpen((open) => (open === name ? null : name)),
  })
  const change = (patch: SettingsPatch) => {
    setOpen(null)
    return live
      .change(patch)
      // The server may have refused a recording because of what was chosen before.
      .then(() => NativeSooth.retryHeld())
      .catch((error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }))
  }
  return (
    <>
      <Choice
        {...row("Listens")}
        icon="ear"
        options={TRANSCRIPTION_MODELS}
        value={settings.transcriptionModel}
        onChange={(transcriptionModel) => void change({ transcriptionModel })}
      />
      <Choice
        {...row("Writes")}
        icon="pen"
        options={CLEANUP_MODELS}
        value={settings.cleanupModel}
        onChange={(cleanupModel) => void change({ cleanupModel })}
      />
      <Choice
        {...row("Tidies up")}
        icon="level"
        options={CLEANUP_LEVELS}
        value={settings.cleanupLevel}
        onChange={(cleanupLevel) => void change({ cleanupLevel })}
      />
      {settings.cleanupLevel !== "off" && (
        <Instructions {...row("Your instructions")} saved={settings.cleanupInstructions} change={change} />
      )}
    </>
  )
}

interface Openable {
  name: string
  open: boolean
  toggle: () => void
}

function Instructions({
  name,
  open,
  toggle,
  saved,
  change,
}: Openable & { saved: string; change: (patch: SettingsPatch) => Promise<void> }) {
  const [typed, setTyped] = useState(saved)
  const cleanupInstructions = typed.trim()
  return (
    <>
      <Row
        icon="note"
        name={name}
        value={open ? null : cleanupInstructions === saved ? saved || "None" : "Not saved yet"}
        onPress={toggle}
        accessibilityState={{ expanded: open }}
      />
      {open && (
        <UnderRow>
          <Field
            label="How should your text turn out?"
            problem={null}
            multiline
            maxLength={INSTRUCTIONS_MAX_LENGTH}
            placeholder="In WhatsApp, write in lowercase."
            value={typed}
            onChangeText={setTyped}
            autoCapitalize="sentences"
            style={styles.instructions}
          />
          <Button
            primary
            style={styles.save}
            disabled={cleanupInstructions === saved}
            onPress={() => void change({ cleanupInstructions })}
          >
            Save instructions
          </Button>
        </UnderRow>
      )}
    </>
  )
}

function Choice<T extends string>({
  icon,
  name,
  open,
  toggle,
  options,
  value,
  onChange,
}: Openable & {
  icon: IconName
  options: readonly { id: T; name: string; description?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <>
      <Row
        icon={icon}
        name={name}
        value={open ? null : options.find(({ id }) => id === value)?.name}
        onPress={toggle}
        accessibilityState={{ expanded: open }}
      />
      {open && (
        <UnderRow>
          <View accessibilityRole="radiogroup" accessibilityLabel={name}>
            {options.map(({ id, name, description }) => {
              const checked = id === value
              return (
                <Press
                  key={id}
                  style={styles.option}
                  onPress={() => onChange(id)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked }}
                >
                  <View style={styles.fill}>
                    <Words color={checked ? "ink" : "quiet"}>{name}</Words>
                    {description && (
                      <Words size="small" voice="firm" color="quiet">
                        {description}
                      </Words>
                    )}
                  </View>
                  {checked && <Icon name="tick" color="voice" size={20} />}
                </Press>
              )
            })}
          </View>
        </UnderRow>
      )}
    </>
  )
}

function Devices({ account: { api } }: { account: Account }) {
  const say = useNotice()
  const [devices, setDevices] = useState<Device[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const load = async () => {
    setError(null)
    try {
      setDevices(await api.devices())
    } catch (error) {
      setError(error)
    }
  }
  useEffect(() => void load(), [api])
  const remove = async (id: string) => {
    try {
      await api.revokeDevice(id)
      setDevices((devices) => devices && devices.filter((device) => device.id !== id))
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
  return (
    <>
      {error ? <Failure error={error} retry={load} /> : !devices && <Loading />}
      {devices?.map(({ id, name, kind, lastUsedAt, current }) => (
        <View key={id} style={styles.device}>
          <Icon name={DEVICE_ICONS[kind]} />
          <View style={styles.fill}>
            <Words>{name}</Words>
            <Words size="small" voice="firm" color="quiet">
              {current ? "This phone" : describeDevice(kind, lastUsedAt)}
            </Words>
          </View>
          {/* Signing out does it for this one. */}
          {!current && (
            <View style={styles.atEnd}>
              <ConfirmButton
                icon="close"
                label="Remove"
                question="Remove for good"
                name={name}
                action={() => remove(id)}
              />
            </View>
          )}
        </View>
      ))}
    </>
  )
}

function WebRow({ icon, name, value, url }: { icon: IconName; name: string; value?: string; url: string }) {
  const say = useNotice()
  return (
    <Row
      icon={icon}
      name={name}
      value={value}
      onPress={async () => {
        const problem = await openWeb(url)
        if (problem) say({ text: problem, failed: true })
      }}
      accessibilityRole="link"
      accessibilityHint="Opens in your browser"
    />
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  atEnd: { marginRight: -12 },
  allowance: { marginBottom: 12 },
  instructions: { minHeight: 96, textAlignVertical: "top" },
  save: { marginTop: 12 },
  option: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 48, paddingVertical: 10 },
  device: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 64, paddingVertical: 8 },
})
