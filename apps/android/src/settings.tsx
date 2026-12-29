import { describeAllowance } from "@sooth/client/allowance"
import type { LiveSettings } from "@sooth/client/live-settings"
import { when } from "@sooth/client/time"
import type { Device, SettingsPatch } from "@sooth/protocol"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  DEVICE_KINDS,
  INSTRUCTIONS_MAX_LENGTH,
  TRANSCRIPTION_MODELS,
} from "@sooth/protocol/models"
import { SOURCE_URL, sourceVersion } from "@sooth/protocol/source"
import { useEffect, useState } from "react"
import { StyleSheet, View } from "react-native"
import { useConnection, useSettings, type Account } from "./account"
import { colors } from "./look"
import NativeSooth, { type SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { commit, explain, openWeb, server } from "./server"
import type { SignIn } from "./sign-in"
import { recordings } from "./takes"
import { Button, ConfirmButton, Failure, Field, Heading, Loading, Press, Screen, Title, Words } from "./ui"
import { NeedsKey } from "./unlock"

export function SettingsScreen({ state, signIn, unlock }: { state: SoothState; signIn: SignIn; unlock: () => void }) {
  const { account, error, connect } = useConnection()
  return (
    <Screen>
      <Title>Settings</Title>
      {account && (account.live || !state.unlocked) ? (
        <>
          {account.live ? (
            <Choices live={account.live.settings} />
          ) : (
            <NeedsKey what="Speech to text and tidy-up" unlock={unlock} />
          )}
          <Devices account={account} />
          {account.me.owner && <Invites />}
        </>
      ) : error ? (
        <Failure error={error} retry={connect} />
      ) : (
        <Loading />
      )}
      <About />
      <Heading>Account</Heading>
      <Words color="quiet">{state.email}</Words>
      {account?.me.free && <Words color="quiet">{describeAllowance(account.me.free)}</Words>}
      <SignOut unsent={state.unsentTakes} signOut={signIn.signOut} />
      <WebLink url={`${server}/delete-account`}>Delete your account</WebLink>
    </Screen>
  )
}

export function SignOut({ unsent, signOut }: { unsent: number; signOut: () => Promise<void> }) {
  return (
    <ConfirmButton
      label="Sign out"
      question={unsent > 0 ? `Sign out and lose ${recordings(unsent)}` : null}
      busyLabel="Signing out"
      action={signOut}
    />
  )
}

function Choices({ live }: { live: LiveSettings }) {
  const settings = useSettings(live)
  const say = useNotice()
  const change = (patch: SettingsPatch) =>
    live
      .change(patch)
      // The server may have refused a recording because of what was chosen before.
      .then(() => NativeSooth.retryHeld())
      .catch((error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }))
  return (
    <>
      <Choice
        title="Speech to text"
        hint="Turns your voice into words."
        options={TRANSCRIPTION_MODELS}
        value={settings.transcriptionModel}
        onChange={(transcriptionModel) => void change({ transcriptionModel })}
      />
      <Choice
        title="Tidy-up model"
        hint="Turns those words into proper writing."
        options={CLEANUP_MODELS}
        value={settings.cleanupModel}
        onChange={(cleanupModel) => void change({ cleanupModel })}
      />
      <Choice
        title="Tidy-up level"
        options={CLEANUP_LEVELS}
        value={settings.cleanupLevel}
        onChange={(cleanupLevel) => void change({ cleanupLevel })}
      />
      {settings.cleanupLevel !== "off" && <Instructions saved={settings.cleanupInstructions} change={change} />}
    </>
  )
}

function Instructions({ saved, change }: { saved: string; change: (patch: SettingsPatch) => Promise<void> }) {
  const [typed, setTyped] = useState(saved)
  const cleanupInstructions = typed.trim()
  return (
    <>
      <Heading>Your own instructions</Heading>
      <Words color="quiet" style={styles.why}>
        These win over the tidy-up level. Name an app to only change how you sound there, like “In WhatsApp, write in
        lowercase”.
      </Words>
      <Field
        label="How should your text turn out?"
        problem={null}
        multiline
        maxLength={INSTRUCTIONS_MAX_LENGTH}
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
    </>
  )
}

function Choice<T extends string>(props: {
  title: string
  hint?: string
  options: readonly { id: T; name: string; description?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const { title, hint, options, value, onChange } = props
  return (
    <>
      <Heading>{title}</Heading>
      {hint && <Words color="quiet">{hint}</Words>}
      <View accessibilityRole="radiogroup" accessibilityLabel={title} style={styles.options}>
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
              <View style={[styles.ring, checked && styles.ringChecked]}>{checked && <View style={styles.dot} />}</View>
              <View style={styles.fill}>
                <Words>{name}</Words>
                {description && (
                  <Words size="small" color="quiet">
                    {description}
                  </Words>
                )}
              </View>
            </Press>
          )
        })}
      </View>
    </>
  )
}

const capitalized = (text: string) => text[0]!.toUpperCase() + text.slice(1)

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
      <Heading>Devices</Heading>
      {error ? <Failure error={error} retry={load} /> : !devices && <Loading />}
      {devices?.map(({ id, name, kind, lastUsedAt, current }) => (
        <View key={id} style={styles.device}>
          <View style={styles.fill}>
            <Words>{name}</Words>
            <Words size="small" color="quiet">
              {current
                ? "This phone"
                : `${capitalized(DEVICE_KINDS[kind])}, ${lastUsedAt ? `last used ${when(lastUsedAt)}` : "not used yet"}`}
            </Words>
          </View>
          {/* Signing out does it for this one. */}
          {!current && (
            <ConfirmButton label="Remove" question="Remove for good" name={name} action={() => remove(id)} />
          )}
        </View>
      ))}
    </>
  )
}

function Invites() {
  return (
    <>
      <Heading>Invites</Heading>
      <WebLink url={`${server}/settings`}>Invite people on the web</WebLink>
    </>
  )
}

const version = sourceVersion(commit)

function About() {
  return (
    <>
      <Heading>About Sooth</Heading>
      <WebLink url={`${server}/transparency`}>Who can see what</WebLink>
      <WebLink url={`${server}/privacy`}>Privacy policy</WebLink>
      <WebLink url={version?.url ?? SOURCE_URL}>
        {version ? `The code of this app, version ${version.short}` : "The code of Sooth"}
      </WebLink>
    </>
  )
}

function WebLink({ url, children }: { url: string; children: string }) {
  const say = useNotice()
  return (
    <Press
      style={styles.link}
      onPress={async () => {
        const problem = await openWeb(url)
        if (problem) say({ text: problem, failed: true })
      }}
      accessibilityRole="link"
      accessibilityHint="Opens in your browser"
    >
      <Words style={styles.linkText}>{children}</Words>
    </Press>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  options: { marginTop: 4 },
  why: { marginBottom: 16 },
  instructions: { minHeight: 96, textAlignVertical: "top" },
  save: { marginTop: 12 },
  option: { flexDirection: "row", gap: 16, minHeight: 48, paddingVertical: 12 },
  ring: {
    width: 22,
    height: 22,
    marginTop: 2,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: colors.quiet,
    alignItems: "center",
    justifyContent: "center",
  },
  ringChecked: { borderColor: colors.ink },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.ink },
  device: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 20, minHeight: 64 },
  link: { minHeight: 48, justifyContent: "center", alignSelf: "flex-start" },
  linkText: { textDecorationLine: "underline" },
})
