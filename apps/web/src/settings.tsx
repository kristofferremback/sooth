import { ApiRequestError } from "@sooth/client"
import { describeAllowance } from "@sooth/client/allowance"
import { DEVICE_ICONS, describeDevice } from "@sooth/client/devices"
import { EXAMPLE } from "@sooth/client/example"
import type { IconName } from "@sooth/client/icons"
import type { LiveAccount } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import { WAYS, wayOf } from "@sooth/client/listens"
import { describeOnlyMyVoice } from "@sooth/client/my-voice"
import { when } from "@sooth/client/time"
import { describeWordCount } from "@sooth/client/word-count"
import { describeLanguages, findLanguage, languagesOf } from "@sooth/protocol/languages"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  tellsVoicesApart,
  TRANSCRIPTION_MAKERS,
  TRANSCRIPTION_MODELS,
  type Me,
  type SettingsPatch,
  type TranscriptionModel,
} from "@sooth/protocol"
import { useState, useSyncExternalStore, type ReactNode, type SubmitEvent } from "react"
import { useAccount, useSession } from "./account"
import { BesideList, Held, useWide } from "./one-stone"
import { Icon } from "./icon"
import { Instructions } from "./instructions"
import { Languages } from "./languages"
import { OwnModels } from "./own-models"
import { Prompts } from "./prompts"
import { useAddPasskey } from "./recovery-key"
import { Link } from "./router"
import { ButtonRow, Group, LinkRow, OpenableRow, OpenableRows, Row, ToggleRow } from "./row"
import { SaidText } from "./said-text"
import {
  ConfirmButton,
  CopyButton,
  explain,
  Failure,
  Field,
  focusHeld,
  Loading,
  Option,
  StoneFoot,
  useBusy,
  useLoad,
  useNotice,
} from "./ui"
import { useWordCount } from "./usage"

/** What is changed often comes first, and what takes something away last. `live` is null without the recovery key. */
export function SettingsScreen({ live }: { live: LiveAccount | null }) {
  const { me, signOut } = useAccount()
  const say = useNotice()
  const [busy, run] = useBusy()
  return (
    <SettingsList>
      {!live && <Locked />}
      <Group title="How Sooth writes">
        {live && (
          <Choices live={live} guide={<LinkRow icon="computer" name="Run your own models" href="/own-models" />} />
        )}
        <UsageRow free={me.free} live={live} />
      </Group>
      <Group title="Recovery key and passkeys">
        {live && (
          <LinkRow
            icon="key"
            name="Save your key"
            about="It opens everything you’ve said, anywhere."
            href="/app/recovery-key"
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
        <LinkRow icon="browser" name="Sooth’s website" href="/" />
      </Group>
      <Group title="Signing out">
        <ButtonRow
          icon="leave"
          name="Sign out"
          about={`You’re ${me.email}. To come back here you need your key, a passkey or another unlocked browser.`}
          disabled={busy}
          onClick={() => run(() => signOut().catch((error: unknown) => say({ text: explain(error), failed: true })))}
        />
      </Group>
      <Group title="Deleting your account">
        <LinkRow icon="trash" name="Delete account" href="/app/delete-account" />
      </Group>
    </SettingsList>
  )
}

function Locked() {
  const held = (
    <Held>
      <div className="texts">
        <p>Your settings are encrypted, and this browser doesn’t have your key yet.</p>
        <Link className="primary" href="/app">
          Unlock this browser
        </Link>
      </div>
      <StoneFoot />
    </Held>
  )
  return useWide() ? <BesideList>{held}</BesideList> : held
}

export function SettingsList({ children }: { children: ReactNode }) {
  return <OpenableRows title="Settings">{children}</OpenableRows>
}

export function UsageRow({ free, live }: { free: Me["free"]; live: LiveAccount | null }) {
  const { count, failed } = useWordCount(live)
  const about = [live && describeWordCount(count, failed), free && describeAllowance(free)]
  return <LinkRow icon="usage" name="Usage" about={about.filter(Boolean).join(" ") || null} href="/app/usage" />
}

function useChange(live: LiveSettings) {
  const say = useNotice()
  return (patch: SettingsPatch) =>
    live.change(patch).catch((error: unknown) => say({ text: `That wasn’t saved. ${explain(error)}`, failed: true }))
}

/** `guide` leads to how someone runs their own models, for as long as they don't. */
export function Choices({ live, guide }: { live: LiveAccount; guide: ReactNode }) {
  const settings = useSyncExternalStore(live.settings.subscribe, live.settings.get)
  const change = useChange(live.settings)
  const canTellVoices = tellsVoicesApart(settings.transcriptionModel)
  const gateway = useSyncExternalStore(live.settings.subscribe, live.settings.getGateway)
  // Theirs were chosen where they run.
  const choosesModels = !gateway?.on
  return (
    <>
      {gateway ? <OwnModels live={live} gateway={gateway} /> : guide}
      {choosesModels && (
        <>
          <Listens
            value={settings.transcriptionModel}
            onChange={(transcriptionModel) => change({ transcriptionModel })}
          />
          <Languages live={live.settings} settings={settings} />
          <ToggleRow
            icon="voice"
            name="Only my voice"
            about={describeOnlyMyVoice(settings.transcriptionModel)}
            on={settings.onlyMyVoice && canTellVoices}
            disabled={!canTellVoices}
            change={(onlyMyVoice) => change({ onlyMyVoice })}
          />
          <Choice
            icon="pen"
            name="Writes"
            options={CLEANUP_MODELS}
            value={settings.cleanupModel}
            onChange={(cleanupModel) => change({ cleanupModel })}
          />
        </>
      )}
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
      {settings.cleanupLevel !== "off" && (
        <>
          <Instructions live={live} saved={settings.cleanupInstructions} change={change} />
          <Prompts live={live} settings={settings} change={change} />
        </>
      )}
    </>
  )
}

/** Looking for a language tells which ones understand it. */
function Listens({ value, onChange }: { value: TranscriptionModel; onChange: (value: TranscriptionModel) => void }) {
  const [typed, setTyped] = useState("")
  const [all, setAll] = useState(false)
  const language = findLanguage(typed)
  const languages = languagesOf(value)
  return (
    <OpenableRow icon="ear" name="Listens" value={TRANSCRIPTION_MODELS.find(({ id }) => id === value)!.name} chooses>
      <ul className="ways">
        {WAYS.map(({ icon, name, about }) => (
          <li key={name}>
            <Icon name={icon} size={20} />
            <span>
              {name} <span className="quiet">{about}</span>
            </span>
          </li>
        ))}
      </ul>
      <div role="radiogroup" aria-label="Listens">
        {TRANSCRIPTION_MAKERS.map(({ maker, models }) => (
          <section key={maker} className="maker" aria-label={maker}>
            <h3>
              {maker}
              <span className="about">{describeLanguages(models[0]!.id, language)}</span>
            </h3>
            {models.map((model) => (
              <Option
                key={model.id}
                group="Listens"
                option={{ id: model.id, name: model.name, way: wayOf(model) }}
                value={value}
                onChange={onChange}
              />
            ))}
          </section>
        ))}
      </div>
      <div className="languages">
        <Field label="Find a language" problem={typed.trim() && !language ? "None of them lists that language." : null}>
          {(field) => (
            <input {...field} value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" />
          )}
        </Field>
        <button className="tool" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Hide languages" : `Show all ${languages.length}`}
        </button>
        {all && <p className="about">{languages.join(", ")}</p>}
      </div>
    </OpenableRow>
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
    <OpenableRow icon={icon} name={title} value={options.find(({ id }) => id === value)?.name} chooses>
      <div role="radiogroup" aria-label={title}>
        {options.map((option) => (
          <Option key={option.id} group={title} option={option} value={value} onChange={onChange} />
        ))}
      </div>
      {children}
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
      focusHeld()
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
}

export function Devices() {
  const { api } = useSession()
  const { data: devices, error, reload } = useLoad(api.devices, { keeps: true })
  const remove = useRemove(api.revokeDevice, reload)
  return (
    <OpenableRow
      icon="computer"
      name="Devices"
      value={devices && (devices.map(({ name }) => name).join(", ") || "None")}
    >
      {error ? <Failure error={error} retry={reload} /> : !devices && <Loading />}
      {devices?.map(({ id, name, kind, lastUsedAt }) => (
        <Row key={id} icon={DEVICE_ICONS[kind]} name={name} about={describeDevice(kind, lastUsedAt)}>
          <ConfirmButton icon="close" label="Remove" question="Remove for good" name={name} action={() => remove(id)} />
        </Row>
      ))}
    </OpenableRow>
  )
}

function Passkeys() {
  const { api, key, refresh } = useAccount()
  const { data: passkeys, error, reload } = useLoad(api.passkeys, { keeps: true })
  const { add, busy, problem } = useAddPasskey(() => void reload())
  const remove = useRemove(api.deletePasskey, () => Promise.all([reload(), refresh()]))
  return (
    <OpenableRow
      icon="fingerprint"
      name="Passkeys"
      value={passkeys && (passkeys.map(({ name }) => name).join(", ") || "None")}
    >
      {error ? <Failure error={error} retry={reload} /> : !passkeys && <Loading />}
      {passkeys?.map(({ id, name, createdAt }) => (
        <Row key={id} icon="fingerprint" name={`Passkey made in ${name}`} about={when(createdAt)}>
          <ConfirmButton icon="close" label="Remove" question="Remove for good" name={name} action={() => remove(id)} />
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
    </OpenableRow>
  )
}

function Invites() {
  const { api } = useAccount()
  const invites = useLoad(api.invites, { keeps: true })
  const waitlist = useLoad(api.waitlist, { keeps: true })
  const say = useNotice()
  const [email, setEmail] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, run] = useBusy()
  const reload = () => Promise.all([invites.reload(), waitlist.reload()])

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
  const letIn = (email: string) =>
    run(async () => {
      try {
        await api.createInvite(email)
        await reload()
        say({ text: `${email} is invited`, unseen: true })
        focusHeld()
      } catch (error) {
        say({ text: explain(error), failed: true })
      }
    })
  const remove = useRemove(api.deleteInvite, reload)
  const turnAway = useRemove(api.leaveWaitlist, reload)
  const error = invites.error ?? waitlist.error
  const loading = !invites.data || !waitlist.data
  const waiting = waitlist.data ?? []
  return (
    <OpenableRow icon="invite" name="Invite people" value={waiting.length ? `${waiting.length} waiting` : undefined}>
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
      {error ? <Failure error={error} retry={reload} /> : loading && <Loading />}
      <ul className="rows">
        {invites.data?.map(({ token, email, url, expiresAt }) => (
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
        {waiting.map(({ id, email, createdAt }) => (
          <li key={id}>
            <p>
              {email}
              <span className="about">On the waitlist since {when(createdAt).replace(/^on /, "")}</span>
            </p>
            <span className="tools">
              <button className="tool" disabled={busy} aria-label={`Invite ${email}`} onClick={() => void letIn(email)}>
                Invite
              </button>
              <ConfirmButton label="Remove" question="Remove for good" name={email} action={() => turnAway(id)} />
            </span>
          </li>
        ))}
      </ul>
    </OpenableRow>
  )
}
