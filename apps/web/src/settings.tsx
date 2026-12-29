import { ApiRequestError } from "@sooth/client"
import { describeAllowance } from "@sooth/client/allowance"
import type { LiveAccount } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import { when } from "@sooth/client/time"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  DEVICE_KINDS,
  INSTRUCTIONS_MAX_LENGTH,
  TRANSCRIPTION_MODELS,
  type SettingsPatch,
} from "@sooth/protocol"
import { useState, useSyncExternalStore, type SubmitEvent } from "react"
import { useAccount, useSession } from "./account"
import { useAddPasskey } from "./recovery-key"
import { Link } from "./router"
import {
  ConfirmButton,
  CopyButton,
  explain,
  Failure,
  Field,
  focusHeading,
  Loading,
  Screen,
  Section,
  useBusy,
  useLoad,
  useNotice,
} from "./ui"

const capitalized = (text: string) => text[0]!.toUpperCase() + text.slice(1)

/** `live` is null in a browser without the recovery key. */
export function SettingsScreen({ live }: { live: LiveAccount | null }) {
  const { me, signOut } = useAccount()
  const say = useNotice()
  const [busy, run] = useBusy()
  return (
    <Screen title="Settings">
      {live ? (
        <Choices live={live.settings} />
      ) : (
        <Section title="Speech and tidy-up">
          <p>These settings are locked, and this browser doesn’t have your key yet.</p>
          <Link className="tool" href="/">
            Unlock this browser
          </Link>
        </Section>
      )}
      {live && (
        <Section title="Recovery key">
          <p className="quiet">Opens your takes, words and settings anywhere. A password manager can keep it for you.</p>
          <Link className="tool" href="/recovery-key">
            Save your key
          </Link>
        </Section>
      )}
      <Devices />
      <Section title="Apps">
        <p className="quiet">Dictate on your computer or phone.</p>
        <div className="tools">
          <Link className="tool" href="/download">
            Get the app
          </Link>
        </div>
      </Section>
      <Passkeys />
      {me.owner && <Invites />}
      <Section title="Usage">
        <p className="quiet">
          {me.owner ? "What everyone has used, and what it cost." : "What you’ve used, and what it cost."}
        </p>
        {me.free && <p>{describeAllowance(me.free)}</p>}
        <div className="tools">
          <Link className="tool" href="/usage">
            See usage
          </Link>
        </div>
      </Section>
      <Section title="Transparency">
        <p className="quiet">What is stored, and who can read it.</p>
        <div className="tools">
          <Link className="tool" href="/transparency">
            See who can see what
          </Link>
          <Link className="tool" href="/privacy">
            Privacy policy
          </Link>
        </div>
      </Section>
      <Section title="Account">
        <p>{me.email}</p>
        <p className="quiet">
          Signing out removes your recovery key from this browser. Coming back takes the key, a passkey or another
          unlocked browser.
        </p>
        <div className="tools">
          <button
            className="tool"
            disabled={busy}
            onClick={() =>
              run(() => signOut().catch((error: unknown) => say({ text: explain(error), failed: true })))
            }
          >
            Sign out
          </button>
          <Link className="tool" href="/delete-account">
            Delete account
          </Link>
        </div>
      </Section>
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
    <>
      <Choice
        title="Speech to text"
        hint="Turns your voice into words."
        options={TRANSCRIPTION_MODELS}
        value={settings.transcriptionModel}
        onChange={(transcriptionModel) => change({ transcriptionModel })}
      />
      <Choice
        title="Tidy-up model"
        hint="Turns those words into proper writing."
        options={CLEANUP_MODELS}
        value={settings.cleanupModel}
        onChange={(cleanupModel) => change({ cleanupModel })}
      />
      <Choice
        title="Tidy-up level"
        options={CLEANUP_LEVELS}
        value={settings.cleanupLevel}
        onChange={(cleanupLevel) => change({ cleanupLevel })}
      />
      {settings.cleanupLevel !== "off" && <Instructions saved={settings.cleanupInstructions} change={change} />}
    </>
  )
}

export function Choice<T extends string>(props: {
  title: string
  hint?: string
  options: readonly { id: T; name: string; description?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const { title, hint, options, value, onChange } = props
  return (
    <Section title={title}>
      {hint && <p className="quiet">{hint}</p>}
      <div role="radiogroup" aria-label={title}>
        {options.map(({ id, name, description }) => (
          <label key={id} className="option">
            <input type="radio" name={title} checked={id === value} onChange={() => onChange(id)} />
            <span>
              {name}
              {description && <span className="quiet">{description}</span>}
            </span>
          </label>
        ))}
      </div>
    </Section>
  )
}

function Instructions({ saved, change }: { saved: string; change: (patch: SettingsPatch) => Promise<void> }) {
  const [typed, setTyped] = useState(saved)
  const [busy, run] = useBusy()
  const cleanupInstructions = typed.trim()
  return (
    <Section title="Your own instructions">
      <p className="quiet">
        These win over the tidy-up level. Name an app to only change how you sound there, like “In WhatsApp, write in
        lowercase”.
      </p>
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
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          )}
        </Field>
        <button className="primary" disabled={busy || cleanupInstructions === saved}>
          Save instructions
        </button>
      </form>
    </Section>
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
    <Section title="Devices">
      {error ? <Failure error={error} retry={reload} /> : !devices && <Loading />}
      {devices?.length === 0 && (
        <p className="quiet">None yet. A device shows up here when you sign it in.</p>
      )}
      <ul className="rows">
        {devices?.map(({ id, name, kind, lastUsedAt }) => (
          <li key={id}>
            <p>
              {name}
              <span className="quiet">
                {capitalized(DEVICE_KINDS[kind])}, {lastUsedAt ? `last used ${when(lastUsedAt)}` : "not used yet"}
              </span>
            </p>
            <ConfirmButton label="Remove" question="Remove for good" name={name} action={() => remove(id)} />
          </li>
        ))}
      </ul>
    </Section>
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
    <Section title="Passkeys">
      <p className="quiet">Unlock your other browsers with your fingerprint, face or screen lock.</p>
      {error ? <Failure error={error} retry={reload} /> : !passkeys && <Loading />}
      <ul className="rows">
        {passkeys?.map(({ id, name, createdAt }) => (
          <li key={id}>
            <p>
              Made in {name}
              <span className="quiet">{when(createdAt)}</span>
            </p>
            <ConfirmButton label="Remove" question="Remove for good" name={name} action={() => remove(id)} />
          </li>
        ))}
      </ul>
      {key && (
        <div className="tools">
          <button className="tool" disabled={busy} onClick={add}>
            Add a passkey
          </button>
        </div>
      )}
      <p className="problem" role="alert">
        {problem}
      </p>
    </Section>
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
    <Section title="Invites">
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
              <span className="quiet">Works until {when(expiresAt).replace(/^on /, "")}</span>
            </p>
            <span className="tools">
              <CopyButton text={url} label="Copy link" />
              <ConfirmButton label="Remove" question="Remove for good" name={email} action={() => remove(token)} />
            </span>
          </li>
        ))}
      </ul>
    </Section>
  )
}
