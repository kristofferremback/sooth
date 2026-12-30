import { ApiRequestError } from "@sooth/client"
import { describeAllowance } from "@sooth/client/allowance"
import { DEVICE_ICONS, describeDevice } from "@sooth/client/devices"
import { EXAMPLE } from "@sooth/client/example"
import type { IconName } from "@sooth/client/icons"
import type { LiveAccount } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import { when } from "@sooth/client/time"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  INSTRUCTIONS_MAX_LENGTH,
  TRANSCRIPTION_MODELS,
  type Me,
  type SettingsPatch,
} from "@sooth/protocol"
import { useState, useSyncExternalStore, type ReactNode, type SubmitEvent } from "react"
import { useAccount, useSession } from "./account"
import { Icon } from "./icon"
import { useAddPasskey } from "./recovery-key"
import { Link } from "./router"
import { ButtonRow, Column, Group, LinkRow, OpenableRow, Row } from "./row"
import { SaidText } from "./said-text"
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

/** What is changed often comes first, and what takes something away last. `live` is null without the recovery key. */
export function SettingsScreen({ live }: { live: LiveAccount | null }) {
  const { me, signOut } = useAccount()
  const say = useNotice()
  const [busy, run] = useBusy()
  return (
    <SettingsList>
      <Column>
        {!live && (
          <section className="group inset">
            <p>How Sooth listens and writes is locked, and this browser doesn’t have your key yet.</p>
            <Link className="primary" href="/">
              Unlock this browser
            </Link>
          </section>
        )}
        <Group title="How Sooth writes">
          {live && <Choices live={live.settings} />}
          <UsageRow free={me.free} />
        </Group>
      </Column>
      <Column>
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
        <Group title="Devices">
          <Devices />
          <LinkRow icon="download" name="Get the app" href="/download" />
          {me.owner && <Invites />}
        </Group>
        <Group title="Privacy">
          <LinkRow icon="eye" name="Who can see what" href="/transparency" />
          <LinkRow icon="lock" name="Privacy policy" href="/privacy" />
        </Group>
        <Group title="Signing out">
          <ButtonRow
            icon="leave"
            name="Sign out"
            about={`You’re ${me.email}. To come back here you need your key, a passkey or another unlocked browser.`}
            disabled={busy}
            onClick={() =>
              run(() => signOut().catch((error: unknown) => say({ text: explain(error), failed: true })))
            }
          />
        </Group>
        <Group title="Deleting your account">
          <LinkRow icon="trash" name="Delete account" href="/delete-account" />
        </Group>
      </Column>
    </SettingsList>
  )
}

export function SettingsList({ children }: { children: ReactNode }) {
  return (
    <Screen title="Settings" hideTitle fromTop stone={null}>
      {children}
    </Screen>
  )
}

export function UsageRow({ free }: { free: Me["free"] }) {
  return <LinkRow icon="usage" name="Usage" about={free && describeAllowance(free)} href="/usage" />
}

function useChange(live: LiveSettings) {
  const say = useNotice()
  return (patch: SettingsPatch) =>
    live
      .change(patch)
      .catch((error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }))
}

export function Choices({ live }: { live: LiveSettings }) {
  const settings = useSyncExternalStore(live.subscribe, live.get)
  const change = useChange(live)
  return (
    <>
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
        icon="tidy"
        name="Tidies up"
        options={CLEANUP_LEVELS.toReversed()}
        value={settings.cleanupLevel}
        onChange={(cleanupLevel) => change({ cleanupLevel })}
      >
        <figure className="example">
          <figcaption className="about">For example</figcaption>
          <SaidText raw={EXAMPLE.raw} text={EXAMPLE.text[settings.cleanupLevel]} />
          <p className="text written" aria-live="polite">
            {EXAMPLE.text[settings.cleanupLevel]}
          </p>
        </figure>
      </Choice>
      {settings.cleanupLevel !== "off" && <Instructions saved={settings.cleanupInstructions} change={change} />}
    </>
  )
}

export function Choice<T extends string>(props: {
  icon: IconName
  name: string
  options: readonly { id: T; name: string; description?: string }[]
  value: T
  onChange: (value: T) => void
  /** What the choice does. */
  children?: ReactNode
}) {
  const { icon, name: title, options, value, onChange, children } = props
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
      {children}
    </OpenableRow>
  )
}

function Instructions({ saved, change }: { saved: string; change: (patch: SettingsPatch) => Promise<void> }) {
  const [typed, setTyped] = useState(saved)
  const [busy, run] = useBusy()
  const cleanupInstructions = typed.trim()
  return (
    <OpenableRow
      icon="note"
      name="Your instructions"
      value={cleanupInstructions === saved ? saved || "None" : "Not saved yet"}
    >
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

/** For something in a list. The button that was pressed goes away with it. */
function useRemove(remove: (id: string) => Promise<unknown>, reload: () => Promise<unknown>) {
  const say = useNotice()
  return async (id: string) => {
    try {
      await remove(id)
      await reload()
      say({ text: "Removed", unseen: true })
      focusHeading()
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
}

export function Devices() {
  const { api } = useSession()
  const { data: devices, error, reload } = useLoad(api.devices)
  const remove = useRemove(api.revokeDevice, reload)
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
  const { data: passkeys, error, reload } = useLoad(api.passkeys)
  const { add, busy, problem } = useAddPasskey(() => void reload())
  const remove = useRemove(api.deletePasskey, () => Promise.all([reload(), refresh()]))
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
  const remove = useRemove(api.deleteInvite, reload)
  return (
      <OpenableRow icon="invite" name="Invite people">
        <p className="quiet">
          Whoever you invite has no monthly limit. Sooth doesn’t send the invite. Copy its link and send it yourself.
        </p>
        <form className="add" onSubmit={invite} noValidate>
          <Field label="Their email" problem={problem}>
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
  )
}
