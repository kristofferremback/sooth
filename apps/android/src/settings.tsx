import { describeAllowance } from "@sooth/client/allowance"
import { EXAMPLE } from "@sooth/client/example"
import { DEVICE_ICONS, describeDevice } from "@sooth/client/devices"
import type { IconName } from "@sooth/client/icons"
import type { LiveSettings } from "@sooth/client/live-settings"
import type { Device, SettingsPatch } from "@sooth/protocol"
import { CLEANUP_LEVELS, CLEANUP_MODELS, INSTRUCTIONS_MAX_LENGTH, TRANSCRIPTION_MODELS } from "@sooth/protocol/models"
import { SOURCE_URL, sourceVersion } from "@sooth/protocol/source"
import { useEffect, useRef, useState } from "react"
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from "react-native"
import { AboveStone } from "./above-stone"
import { useConnection, useSettings, type Account } from "./account"
import { Icon } from "./icon"
import { colors } from "./look"
import { Mark } from "./mark"
import NativeSooth, { type SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { Group, Row, UnderRow } from "./row"
import { SaidText } from "./said-text"
import { commit, explain, openWeb, server } from "./server"
import type { SignIn } from "./sign-in"
import { recordings } from "./takes"
import {
  Button,
  ConfirmButton,
  Failure,
  Field,
  Loading,
  LowScroll,
  Press,
  StoneFoot,
  Switch,
  useConfirm,
  Words,
} from "./ui"
import { NeedsKey } from "./unlock"

/** What is changed often is at the end, near the thumb. */
export function SettingsScreen({ state, signIn, unlock }: { state: SoothState; signIn: SignIn; unlock: () => void }) {
  const { account, error, connect } = useConnection()
  const live = account?.live?.settings
  return (
    <AboveStone
      stone={
        live ? (
          <TidiesUp live={live} />
        ) : account && !state.unlocked ? (
          <NeedsKey what="Your settings" unlock={unlock} />
        ) : error ? (
          <Failure error={error} retry={connect} />
        ) : (
          <StoneFoot expression="chewing" />
        )
      }
    >
      <LowScroll>
        <Group>
          <WebRow icon="eye" name="Who can see what" url={`${server}/transparency`} />
          <WebRow icon="lock" name="Privacy policy" url={`${server}/privacy`} />
          <WebRow icon="code" name="The code" value={version?.short} url={version?.url ?? SOURCE_URL} />
        </Group>
        <Group>
          <WebRow icon="trash" name="Delete your account" url={`${server}/delete-account`} />
          <SignOut email={state.email} unsent={state.unsentTakes} signOut={signIn.signOut} />
          {account?.me.free && (
            <Words color="quiet" style={styles.allowance}>
              {describeAllowance(account.me.free)}
            </Words>
          )}
        </Group>
        {account && (
          <Group>
            <Devices account={account} />
            {account.me.owner && <WebRow icon="invite" name="Invite people" url={`${server}/settings`} />}
          </Group>
        )}
        <BubbleRow on={state.bubbleShown} />
        {live && <Choices live={live} />}
      </LowScroll>
    </AboveStone>
  )
}

const MOVE = { duration: 240, easing: Easing.bezier(0.3, 0, 0.2, 1), useNativeDriver: true }

/** The stone sits at the edge of the screen when it is on, and away from it when it is off. */
function BubbleRow({ on }: { on: boolean }) {
  const place = useRef(new Animated.Value(on ? 1 : 0)).current
  useEffect(() => {
    const toValue = on ? 1 : 0
    // React Native animates also when the system's "remove animations" is on.
    void AccessibilityInfo.isReduceMotionEnabled().then((still) =>
      still ? place.setValue(toValue) : Animated.timing(place, { ...MOVE, toValue }).start(),
    )
  }, [on])
  return (
    <Row
      icon="stone"
      name="Bubble"
      onPress={() => NativeSooth.setBubbleShown(!on)}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
    >
      <View style={styles.switch}>
        <Animated.View
          style={{
            opacity: place.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
            transform: [{ translateX: place.interpolate({ inputRange: [0, 1], outputRange: [0, 22] }) }],
          }}
        >
          <Mark size={24} />
        </Animated.View>
      </View>
    </Row>
  )
}

function useChange(live: LiveSettings) {
  const say = useNotice()
  return (patch: SettingsPatch) =>
    live
      .change(patch)
      // The server may have refused a recording because of what was chosen before.
      .then(() => NativeSooth.retryHeld())
      .catch((error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }))
}

/** Shows what each level does, instead of explaining it. */
function TidiesUp({ live }: { live: LiveSettings }) {
  const { cleanupLevel } = useSettings(live)
  const change = useChange(live)
  return (
    <>
      <SaidText raw={EXAMPLE.raw} text={EXAMPLE.text[cleanupLevel]} />
      <Words size="reading" voice="written" accessibilityLiveRegion="polite">
        {EXAMPLE.text[cleanupLevel]}
      </Words>
      <View style={styles.levels}>
        <Switch
          label="Tidies up"
          options={CLEANUP_LEVELS.toReversed()}
          value={cleanupLevel}
          onChange={(cleanupLevel) => void change({ cleanupLevel })}
        />
      </View>
    </>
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
  const { busy, asking, button } = useConfirm({ asks: unsent > 0, action: signOut })
  return (
    <Row
      icon="leave"
      name={busy ? "Signing out" : asking ? `Sign out and lose ${recordings(unsent)}` : "Sign out"}
      value={asking ? null : email}
      danger={asking}
      {...button}
      accessibilityLiveRegion="polite"
    />
  )
}

function Choices({ live }: { live: LiveSettings }) {
  const settings = useSettings(live)
  const save = useChange(live)
  const [open, setOpen] = useState<string | null>(null)
  const row = (name: string) => ({
    name,
    open: open === name,
    toggle: () => setOpen((open) => (open === name ? null : name)),
  })
  const change = (patch: SettingsPatch) => {
    setOpen(null)
    return save(patch)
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
          <Icon name={DEVICE_ICONS[kind]} color="voice" size={20} />
          <View style={styles.fill}>
            <Words>{name}</Words>
            <Words size="small" voice="firm" color="quiet">
              {current ? "This phone" : describeDevice(kind, lastUsedAt)}
            </Words>
          </View>
          {/* Signing out does it for this one. */}
          {!current && (
            <ConfirmButton
              icon="close"
              label="Remove"
              question="Remove for good"
              name={name}
              action={() => remove(id)}
            />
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
  allowance: { paddingHorizontal: 14, paddingVertical: 6 },
  switch: { width: 54, height: 32, borderRadius: 16, padding: 3, backgroundColor: colors.edge },
  levels: { marginTop: 14, marginHorizontal: -6, marginBottom: 8 },
  instructions: { minHeight: 96, textAlignVertical: "top" },
  save: { marginTop: 8 },
  option: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 48, paddingVertical: 6 },
  device: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 48, paddingLeft: 14, paddingVertical: 4 },
})
