import { ApiRequestError } from "@sooth/client"
import { describeAllowance } from "@sooth/client/allowance"
import { DEVICE_ICONS, describeDevice } from "@sooth/client/devices"
import type { IconName } from "@sooth/client/icons"
import type { LiveAccount } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import { when } from "@sooth/client/time"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  INSTRUCTIONS_MAX_LENGTH,
  TRANSCRIPTION_MODELS,
  type SettingsPatch,
} from "@sooth/protocol"
import { useState, useSyncExternalStore, type SubmitEvent } from "react"
import { useAccount, useSession } from "./account"
import { Icon } from "./icon"
import { useAddPasskey } from "./recovery-key"
import { ButtonRow, Group, LinkRow, OpenableRow, Row } from "./row"
import {
  ConfirmButton,
  CopyButton,
  explain,
  Failure,
  Field,
  focusHeading,
  Loading,
  Screen,
  useBusy,
  useLoad,
  useNotice,
} from "./ui"

/** `live` is null in a browser without the recovery key. */
export function SettingsScreen({ live }: { live: LiveAccount | null }) {
  const { me, signOut } = useAccount()
  const say = useNotice()
  const [busy, run] = useBusy()
  return (
    <Screen title="Settings" hideTitle>
      {live ? (
        <Choices live={live.settings} />
      ) : (
        <Group title="Recovery key">
          <LinkRow
            icon="lock"
            name="Unlock this browser"
            about="How Sooth listens and writes is locked, and this browser doesn’t have your key yet."
            href="/"
          />
        </Group>
      )}
      <Group title="Devices">
        <Devices />
        <LinkRow icon="download" name="Get the app" href="/download" />
      </Group>
      <Group title="Recovery key and passkeys">
        {live && (
          <LinkRow
            icon="key"
            name="Save your key"
            about="It opens everything you’ve said, anywhere."
            href="/recovery-key"
          />
        )}
        <Passkeys />
      </Group>
      {me.owner && <Invites />}
      <Group title="Usage and privacy">
        <LinkRow icon="usage" name="Usage" about={me.free && describeAllowance(me.free)} href="/usage" />
        <LinkRow icon="eye" name="Who can see what" href="/transparency" />
        <LinkRow icon="lock" name="Privacy policy" href="/privacy" />
      </Group>
      <Group title="Account">
        <ButtonRow
          icon="leave"
          name="Sign out"
          about={`You’re ${me.email}. To come back here you need your key, a passkey or another unlocked browser.`}
          disabled={busy}
          onClick={() =>
            run(() => signOut().catch((error: unknown) => say({ text: explain(error), failed: true })))
          }
        />
        <LinkRow icon="trash" name="Delete account" href="/delete-account" />
      </Group>
    </Screen>
  )
}

export function Choices({ live }: { live: LiveSettings }) {
  const settings = useSyncExternalStore(live.subscribe, live.get)
  const say = useNotice()
  const change = (patch: SettingsPatch) =>
    live.change(patch).then(
      () => say({ text: "Saved" }),
      (error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }),
    )
  return (
    <Group title="How Sooth writes">
      <Choice
        icon="ear"
        name="Listens"
        options={TRANSCRIPTION_MODELS}
        value={settings.transcriptionModel}
        onChange={(transcriptionModel) => change({ transcriptionModel })}
      />
      <Choice
        icon="pen"
        name="Writes"
        options={CLEANUP_MODELS}
        value={settings.cleanupModel}
        onChange={(cleanupModel) => change({ cleanupModel })}
      />
      <Choice
        icon="level"
        name="Tidies up"
        options={CLEANUP_LEVELS}
        value={settings.cleanupLevel}
        onChange={(cleanupLevel) => change({ cleanupLevel })}
      />
      {settings.cleanupLevel !== "off" && <Instructions saved={settings.cleanupInstructions} change={change} />}
    </Group>
  )
}

export function Choice<T extends string>(props: {
  icon: IconName
  name: string
  options: readonly { id: T; name: string; description?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const { icon, name: title, options, value, onChange } = props
  return (
    <OpenableRow icon={icon} name={title} value={options.find(({ id }) => id === value)?.name}>
      <div role="radiogroup" aria-label={title}>
        {options.map(({ id, name, description }) => (
          <label key={id} className="option">
            <input className="unseen" type="radio" name={title} checked={id === value} onChange={() => onChange(id)} />
            <span className="name">
              {name}
              {description && <span className="about">{description}</span>}
            </span>
            <Icon name="tick" size={20} />
          </label>
        ))}
      </div>
    </OpenableRow>
  )
}

function Instructions({ saved, change }: { saved: string; change: (patch: SettingsPatch) => Promise<void> }) {
  const [typed, setTyped] = useState(saved)
  const [busy, run] = useBusy()
  const cleanupInstructions = typed.trim()
  return (
    <OpenableRow icon="note" name="Your instructions" value={cleanupInstructions === saved ? saved || "None" : "Not saved yet"}>
      <form
        className="instructions"
        onSubmit={(event) => {
          event.preventDefault()
          void run(() => change({ cleanupInstructions }))
        }}
      >
        <Field label="How should your text turn out?" problem={null}>
          {(field) => (
            <textarea
              {...field}
              rows={3}
              maxLength={INSTRUCTIONS_MAX_LENGTH}
              placeholder="In WhatsApp, write in lowercase."
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          )}
        </Field>
        <button className="primary" disabled={busy || cleanupInstructions === saved}>
          Save instructions
        </button>
      </form>
    </OpenableRow>
  )
}

export function Devices() {
  const { api } = useSession()
  const say = useNotice()
  const { data: devices, error, reload } = useLoad(api.devices)
  const remove = async (id: string) => {
    try {
      await api.revokeDevice(id)
      await reload()
      say({ text: "Removed" })
      focusHeading()
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
  return (
    <>
      {error ? <Failure error={error} retry={reload} /> : !devices && <Loading />}
      {devices?.map(({ id, name, kind, lastUsedAt }) => (
        <Row
          key={id}
          icon={DEVICE_ICONS[kind]}
          name={name}
          about={describeDevice(kind, lastUsedAt)}
        >
          <ConfirmButton
            icon="close"
            label="Remove"
            question="Remove for good"
            name={name}
            action={() => remove(id)}
          />
        </Row>
      ))}
    </>
  )
}

function Passkeys() {
  const { api, key, refresh } = useAccount()
  const say = useNotice()
  const { data: passkeys, error, reload } = useLoad(api.passkeys)
  const { add, busy, problem } = useAddPasskey(() => void reload())
  const remove = async (id: string) => {
    try {
      await api.deletePasskey(id)
      await Promise.all([reload(), refresh()])
      say({ text: "Removed" })
      focusHeading()
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
  return (
    <>
      {error ? <Failure error={error} retry={reload} /> : !passkeys && <Loading />}
      {passkeys?.map(({ id, name, createdAt }) => (
        <Row key={id} icon="fingerprint" name={`Passkey made in ${name}`} about={when(createdAt)}>
          <ConfirmButton
            icon="close"
            label="Remove"
            question="Remove for good"
            name={name}
            action={() => remove(id)}
          />
        </Row>
      ))}
      {key && (
        <ButtonRow
          icon="add"
          name="Add a passkey"
          about="Opens other browsers with your fingerprint, face or screen lock."
          disabled={busy}
          onClick={add}
        />
      )}
      <p className="problem" role="alert">
        {problem}
      </p>
    </>
  )
}

function Invites() {
  const { api } = useAccount()
  const say = useNotice()
  const { data: invites, error, reload } = useLoad(api.invites)
  const [email, setEmail] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()

  const invite = (event: SubmitEvent) => {
    event.preventDefault()
    void run(async () => {
      try {
        await api.createInvite(email.trim())
        setProblem(null)
        setEmail("")
        await reload()
      } catch (error) {
        const refused = error instanceof ApiRequestError && error.status === 400
        setProblem(refused ? "That isn’t an email address. Check it for typos." : explain(error))
      }
    })
  }
  const remove = async (token: string) => {
    try {
      await api.deleteInvite(token)
      await reload()
      say({ text: "Removed" })
      focusHeading()
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
  return (
    <Group title="Invites">
      <OpenableRow icon="invite" name="Invite people">
        <p className="quiet">
          Whoever you invite has no monthly limit. Sooth doesn’t send the invite. Copy its link and send it yourself.
        </p>
        <form className="add" onSubmit={invite} noValidate>
          <Field label="Their Google email" problem={problem}>
            {(field) => (
              <input
                {...field}
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="off"
              />
            )}
          </Field>
          <button className="primary" disabled={busy}>
            Invite
          </button>
        </form>
        {error ? <Failure error={error} retry={reload} /> : !invites && <Loading />}
        <ul className="rows">
          {invites?.map(({ token, email, url, expiresAt }) => (
            <li key={token}>
              <p>
                {email}
                <span className="about">Works until {when(expiresAt).replace(/^on /, "")}</span>
              </p>
              <span className="tools">
                <CopyButton text={url} label="Copy link" />
                <ConfirmButton label="Remove" question="Remove for good" name={email} action={() => remove(token)} />
              </span>
            </li>
          ))}
        </ul>
      </OpenableRow>
    </Group>
  )
}
