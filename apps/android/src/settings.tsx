import { describeAllowance } from "@sooth/client/allowance"
import { DEVICE_ICONS, describeDevice } from "@sooth/client/devices"
import { EXAMPLE } from "@sooth/client/example"
import type { IconName } from "@sooth/client/icons"
import type { LiveAccount } from "@sooth/client/live-account"
import { describeSpokenLanguages, WAYS, wayOf } from "@sooth/client/listens"
import { describeOnlyMyVoice } from "@sooth/client/my-voice"
import { describePrompts, type PromptDrafts } from "@sooth/client/prompts"
import { describeWordCount } from "@sooth/client/word-count"
import type { SettingsPatch, TranscriptionModel } from "@sooth/protocol"
import { describeLanguages, findLanguage, languagesOf } from "@sooth/protocol/languages"
import {
  CLEANUP_LEVELS,
  CLEANUP_MODELS,
  tellsVoicesApart,
  TRANSCRIPTION_MAKERS,
  TRANSCRIPTION_MODELS,
} from "@sooth/protocol/models"
import { releaseUrl, SOURCE_URL, sourceVersion } from "@sooth/protocol/source"
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react"
import { StyleSheet, View } from "react-native"
import { never, useConnection, type Account } from "./account"
import { Icon } from "./icon"
import { Instructions } from "./instructions"
import { Languages } from "./languages"
import { useColors } from "./look"
import NativeSooth, { type SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { Columns, Held, Loading, Spot, StoneList, Tall } from "./one-stone"
import { OwnModels } from "./own-models"
import { WholePrompts } from "./prompts"
import { Row, ToggleRow } from "./row"
import { SaidText } from "./said-text"
import { commit, explain, openWeb, server, version } from "./server"
import type { SignIn } from "./sign-in"
import { recordings } from "./takes"
import { ConfirmButton, Failure, Input, pebble, Press, StoneFoot, useBack, useConfirm, Words } from "./ui"
import { NeedsKey } from "./unlock"

/** Something in the list, and what the stone holds when it is open. */
interface Item {
  id: string
  /** The first of those about the same. */
  begins?: boolean
  row: (press: () => void) => ReactNode
  held?: (order: number) => ReactNode
}

/** What is changed often comes first, and what takes something away last. */
export function SettingsScreen(props: {
  state: SoothState
  signIn: SignIn
  unlock: () => void
  /** Where Android doesn't let it float yet. */
  addBubble: () => void
  openId: string | null
  setOpenId: Dispatch<SetStateAction<string | null>>
  /** The instructions that someone hasn't saved. Null when they are as they were. */
  note: string | null
  setNote: Dispatch<SetStateAction<string | null>>
  prompts: PromptDrafts
  setPrompts: Dispatch<SetStateAction<PromptDrafts>>
}) {
  const { state, signIn, unlock, addBubble, openId, setOpenId, note, setNote, prompts, setPrompts } = props
  const { account, error, connect } = useConnection()
  const live = account?.live
  const close = () => setOpenId(null)
  const choices = useChoices({ live, openId, close, typed: note, type: setNote, prompts, setPrompts })

  const instead = !live && (
    <View style={styles.instead}>
      {account && !state.unlocked ? (
        <NeedsKey what="Your settings" unlock={unlock} />
      ) : error ? (
        <Failure error={error} retry={connect} />
      ) : (
        <Loading />
      )}
    </View>
  )
  const floats = state.accessibility === "on"
  const ownItems: Item[] = [
    {
      id: "bubble",
      begins: true,
      row: () => (
        <ToggleRow
          icon="stone"
          name="Bubble"
          on={floats && state.bubbleShown}
          change={floats ? NativeSooth.setBubbleShown : addBubble}
        />
      ),
    },
    {
      id: "keyboard",
      row: () => (
        <ToggleRow
          icon="keyboard"
          name="Sooth keyboard"
          about={`A low one, with the stone in it and no letters.${floats ? " Hold the bubble to switch to it." : ""}`}
          on={state.keyboard}
          change={NativeSooth.setKeyboard}
        />
      ),
    },
    ...(state.keyboard
      ? [
          {
            id: "keys",
            row: () => (
              <ToggleRow
                icon="side"
                name="Its keys on the left"
                on={state.keysOnLeft}
                change={NativeSooth.setKeysOnLeft}
              />
            ),
          },
        ]
      : []),
    {
      id: "screen",
      row: () => (
        <ToggleRow
          icon="screen"
          name={floats ? "Read the screen" : "Read the text around the cursor"}
          about={
            floats
              ? "To spell names as they’re written there, go on with your sentence and change text you’ve selected."
              : "To go on with your sentence and change text you’ve selected."
          }
          on={state.readScreen}
          change={NativeSooth.setReadScreen}
        />
      ),
    },
    ...(state.readScreen && floats
      ? [
          {
            id: "learns",
            row: () => (
              <ToggleRow
                icon="words"
                name="Learn from your corrections"
                about="When you correct a name or a rare word that Sooth wrote, it goes into your words."
                on={state.learns}
                change={NativeSooth.setLearns}
              />
            ),
          },
        ]
      : []),
    {
      id: "paste",
      row: () => (
        <ToggleRow
          icon="paste"
          name="Paste what you’ve copied"
          about="Where you say “paste here”, without sending it to the server."
          on={state.pasteCopied}
          change={NativeSooth.setPasteCopied}
        />
      ),
    },
    {
      id: "usage",
      row: () => (
        <>
          <WebRow icon="usage" name="Usage" url={`${server}/app/usage`} />
          {live && <SaidSoFar live={live} />}
          {account?.me.free && (
            <Words size="small" voice="firm" color="quiet" style={styles.allowance}>
              {describeAllowance(account.me.free)}
            </Words>
          )}
        </>
      ),
    },
    {
      id: "key",
      begins: true,
      row: () => <WebRow icon="key" name="Recovery key and passkeys" url={`${server}/app/settings`} />,
    },
    ...(account ? [{ id: "devices", begins: true, row: () => <Devices account={account} /> }] : []),
    ...(account?.me.owner
      ? [{ id: "invite", row: () => <WebRow icon="invite" name="Invite people" url={`${server}/app/settings`} /> }]
      : []),
    {
      id: "transparency",
      begins: true,
      row: () => <WebRow icon="eye" name="Who can see what" url={`${server}/transparency`} />,
    },
    { id: "privacy", row: () => <WebRow icon="lock" name="Privacy policy" url={`${server}/privacy`} /> },
    {
      id: "version",
      row: () => <WebRow icon="version" name="Version" value={version} url={releaseUrl(`android-v${version}`)} />,
    },
    {
      id: "code",
      row: () => <WebRow icon="code" name="The code" value={source?.short} url={source?.url ?? SOURCE_URL} />,
    },
    {
      id: "sign-out",
      begins: true,
      row: () => <SignOut email={state.email} unsent={state.unsentTakes} signOut={signIn.signOut} />,
    },
    { id: "delete", row: () => <WebRow icon="trash" name="Delete account" url={`${server}/app/delete-account`} /> },
  ]
  const top: Item[] = choices ?? [{ id: "instead", row: () => instead }]
  // They would move when what comes before them arrives.
  const isReady = useRef(false)
  isReady.current ||= !!account || !!error
  const items = isReady.current ? [...top, ...ownItems] : top
  const open = items.find(({ id }) => id === openId)
  useBack(!!open, close)
  return (
    <Columns held={open?.held?.(items.indexOf(open))}>
      <StoneList
        items={items}
        openId={open ? openId : null}
        press={(id) => setOpenId((open) => (open === id ? null : id))}
        renderAbove={({ begins }) => begins && <View style={styles.gap} />}
        renderRow={({ row }, press) => row(press)}
        renderHeld={({ held }, order) => held?.(order)}
        initialNumToRender={items.length}
        header={null}
        footer={null}
      />
    </Columns>
  )
}

const source = sourceVersion(commit)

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

const ear: Named = { id: "ear", icon: "ear", name: "Listens" }
const spoken: Named = { id: "languages", icon: "languages", name: "Languages" }
const note: Named = { id: "note", icon: "note", name: "Your instructions" }
const whole: Named = { id: "prompts", icon: "code", name: "Whole prompts" }
const own: Named = { id: "own", icon: "computer", name: "Your own models" }

function SaidSoFar({ live }: { live: LiveAccount }) {
  const count = useSyncExternalStore(live.settings.subscribe, live.settings.getWordCount)
  const [failed, setFailed] = useState(false)
  useEffect(() => void live.words.catchUp().catch(() => setFailed(true)), [live])
  return (
    <Words size="small" voice="firm" color="quiet" style={styles.allowance}>
      {describeWordCount(count, failed)}
    </Words>
  )
}

/** Null while there is nothing to choose for. */
function useChoices(props: {
  live: LiveAccount | null | undefined
  openId: string | null
  close: () => void
  /** Instructions. */
  typed: string | null
  type: Dispatch<SetStateAction<string | null>>
  prompts: PromptDrafts
  setPrompts: Dispatch<SetStateAction<PromptDrafts>>
}): Item[] | null {
  const { live, openId, close, typed, type, prompts, setPrompts } = props
  const settings = useSyncExternalStore(live?.settings.subscribe ?? never, live?.settings.get ?? (() => null))
  const trying = useSyncExternalStore(live?.tries.subscribe ?? never, () => live?.tries.getState().busy ?? false)
  const gateway = useSyncExternalStore(live?.settings.subscribe ?? never, live?.settings.getGateway ?? (() => null))
  // Whatever closed what they were for.
  useEffect(() => () => live?.tries.clear(), [openId, live])
  const say = useNotice()
  if (!live || !settings) return null
  /** Whether it was. */
  const save = async (saving: Promise<void>): Promise<boolean> => {
    try {
      await saving
    } catch (error) {
      say({ text: `That wasn’t saved. ${explain(error)}`, failed: true })
      return false
    }
    // The server may have refused a recording because of what was chosen before.
    NativeSooth.retryHeld()
    return true
  }
  const change = (patch: SettingsPatch) => save(live.settings.change(patch))

  const choice = <T extends string>(
    named: Named,
    options: readonly Option<T>[],
    value: T,
    onChange: (value: T) => void,
    example?: ReactNode,
  ): Item => ({
    id: named.id,
    row: (press) => (
      <Opens {...named} value={options.find(({ id }) => id === value)?.name} open={openId === named.id} press={press} />
    ),
    held: (order) => (
      <Held key={named.id} id={named.id} order={order} foot={false} close={close}>
        <Name {...named} close={close} />
        <Options label={named.name} options={options} value={value} onChange={onChange} />
        {example}
      </Held>
    ),
  })
  const { transcriptionModel, onlyMyVoice, cleanupModel, cleanupLevel, cleanupInstructions } = settings
  const canTellVoices = tellsVoicesApart(transcriptionModel)
  const edited = typed !== null && typed.trim() !== cleanupInstructions
  const opens = (named: Named, value: string) => (press: () => void) => (
    <Opens {...named} value={value} open={openId === named.id} press={press} />
  )
  // Someone's own were chosen where they run.
  const models: Item[] = [
    {
      id: ear.id,
      row: opens(ear, TRANSCRIPTION_MODELS.find(({ id }) => id === transcriptionModel)!.name),
      held: (order) => (
        <Held key={ear.id} id={ear.id} order={order} foot={false} close={close}>
          <Name {...ear} close={close} />
          <Listens value={transcriptionModel} onChange={(to) => void change({ transcriptionModel: to })} />
        </Held>
      ),
    },
    {
      id: spoken.id,
      row: opens(spoken, describeSpokenLanguages(settings)),
      held: (order) => (
        <Held key={spoken.id} id={spoken.id} order={order} foot={false} close={close}>
          <Name {...spoken} close={close} />
          <Languages live={live.settings} settings={settings} save={save} />
        </Held>
      ),
    },
    {
      id: "voice",
      row: () => (
        <ToggleRow
          icon="voice"
          name="Only my voice"
          about={describeOnlyMyVoice(transcriptionModel)}
          on={onlyMyVoice && canTellVoices}
          disabled={!canTellVoices}
          change={(to) => void change({ onlyMyVoice: to })}
        />
      ),
    },
    choice(
      { id: "pen", icon: "pen", name: "Writes" },
      CLEANUP_MODELS,
      cleanupModel,
      (to) => void change({ cleanupModel: to }),
    ),
  ]
  return [
    ...(gateway
      ? [
          {
            id: own.id,
            row: opens(own, gateway.on ? gateway.name : `${gateway.name}, off`),
            held: (order: number) => (
              <Held key={own.id} id={own.id} order={order} foot close={close}>
                <Tall>
                  <Name {...own} close={close} />
                  <OwnModels live={live} gateway={gateway} save={save} />
                </Tall>
                <StoneFoot close={close} />
              </Held>
            ),
          },
        ]
      : []),
    ...(gateway?.on ? [] : models),
    choice(
      { id: "tidy", icon: "tidy", name: "Tidies up" },
      CLEANUP_LEVELS.toReversed(),
      cleanupLevel,
      (to) => void change({ cleanupLevel: to }),
      <View style={styles.example}>
        <SaidText raw={EXAMPLE.raw} text={EXAMPLE.text[cleanupLevel]} />
        <Words voice="written" accessibilityLiveRegion="polite">
          {EXAMPLE.text[cleanupLevel]}
        </Words>
      </View>,
    ),
    ...(cleanupLevel === "off"
      ? []
      : [
          {
            id: note.id,
            row: opens(note, edited ? "Not saved yet" : cleanupInstructions || "None"),
            held: (order: number) => (
              <Held key={note.id} id={note.id} order={order} foot chews={trying} close={close}>
                <Instructions
                  name={<Name {...note} close={close} />}
                  live={live}
                  saved={cleanupInstructions}
                  typed={typed}
                  type={type}
                  change={change}
                  close={close}
                />
              </Held>
            ),
          },
          {
            id: whole.id,
            row: opens(whole, Object.keys(prompts).length ? "Not saved yet" : describePrompts(settings)),
            held: (order: number) => (
              <Held key={whole.id} id={whole.id} order={order} foot chews={trying} close={close}>
                <WholePrompts
                  name={<Name {...whole} close={close} />}
                  live={live}
                  settings={settings}
                  drafts={prompts}
                  setDrafts={setPrompts}
                  change={change}
                  close={close}
                />
              </Held>
            ),
          },
        ]),
  ]
}

interface Named {
  id: string
  icon: IconName
  name: string
}

interface Option<T> {
  id: T
  name: string
  description?: string
  way?: { icon: IconName; aloud: string }
}

function Opens({ icon, name, value, open, press }: Named & { value?: string; open: boolean; press: () => void }) {
  return <Row icon={icon} name={name} value={value} onPress={press} accessibilityState={{ expanded: open }} />
}

/** What the stone lies on, at its top. */
function Name({ icon, name, close }: Named & { close: () => void }) {
  return (
    <Press style={styles.name} onPress={close} accessibilityRole="button" accessibilityLabel={`${name}, close`}>
      <Icon name={icon} size={20} />
      <Words color="quiet">{name}</Words>
    </Press>
  )
}

/** Looking for a language tells which ones understand it. */
function Listens({ value, onChange }: { value: TranscriptionModel; onChange: (value: TranscriptionModel) => void }) {
  const [typed, setTyped] = useState("")
  const [all, setAll] = useState(false)
  const language = findLanguage(typed)
  const languages = languagesOf(value)
  return (
    <>
      <View style={styles.ways}>
        {WAYS.map(({ icon, name, about }) => (
          <View key={name} style={styles.way}>
            <Icon name={icon} size={20} />
            <Words size="small" voice="firm" style={styles.fill}>
              {name}{" "}
              <Words size="small" voice="firm" color="quiet">
                {about}
              </Words>
            </Words>
          </View>
        ))}
      </View>
      <View accessibilityRole="radiogroup" accessibilityLabel={ear.name} style={styles.options}>
        {TRANSCRIPTION_MAKERS.map(({ maker, models }) => (
          <View key={maker}>
            <View style={styles.maker}>
              <Words accessibilityRole="header">{maker}</Words>
              <Words size="small" voice="firm" color="quiet" style={styles.shrinks}>
                {describeLanguages(models[0]!.id, language)}
              </Words>
            </View>
            {models.map((model) => (
              <OptionRow
                key={model.id}
                option={{ id: model.id, name: model.name, way: wayOf(model) }}
                value={value}
                onChange={onChange}
              />
            ))}
          </View>
        ))}
      </View>
      <View style={styles.languages}>
        <Input
          value={typed}
          onChangeText={setTyped}
          placeholder="Find a language"
          accessibilityLabel="Find a language"
          autoCorrect={false}
        />
        {!!typed.trim() && !language && (
          <Words size="small" voice="firm" color="danger" accessibilityLiveRegion="polite">
            None of them lists that language.
          </Words>
        )}
        <Press
          style={styles.all}
          onPress={() => setAll(!all)}
          accessibilityRole="button"
          accessibilityState={{ expanded: all }}
        >
          <Words size="small" voice="firm" color="quiet">
            {all ? "Hide languages" : `Show all ${languages.length}`}
          </Words>
        </Press>
        {all && (
          <Words size="small" voice="firm" color="quiet">
            {languages.join(", ")}
          </Words>
        )}
      </View>
    </>
  )
}

/** The stone's mouth is at the one that is chosen. */
function Options<T extends string>(props: {
  label: string
  options: readonly Option<T>[]
  value: T
  onChange: (value: T) => void
}) {
  const { label, options, value, onChange } = props
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.options}>
      {options.map((option) => (
        <OptionRow key={option.id} option={option} value={value} onChange={onChange} />
      ))}
    </View>
  )
}

function OptionRow<T extends string>(props: { option: Option<T>; value: T; onChange: (value: T) => void }) {
  const { option, value, onChange } = props
  const { id, name, description, way } = option
  const { hollow } = useColors()
  const checked = id === value
  return (
    <Press
      style={[styles.option, checked && { backgroundColor: hollow }]}
      onPress={() => onChange(id)}
      accessibilityRole="radio"
      accessibilityLabel={way && name + way.aloud}
      accessibilityState={{ checked }}
    >
      {way && <Icon name={way.icon} color={checked ? "ink" : "quiet"} size={20} />}
      <View style={styles.fill}>
        <Words color={checked ? "ink" : "quiet"}>{name}</Words>
        {description && (
          <Words size="small" voice="firm" color="quiet">
            {description}
          </Words>
        )}
      </View>
      {/* Its place is kept, so that no line breaks elsewhere when someone chooses. */}
      <View style={styles.sign}>{checked && <Spot width={24} />}</View>
    </Press>
  )
}

function Devices({ account: { api, devices } }: { account: Account }) {
  const say = useNotice()
  const { connect } = useConnection()
  const [removed, setRemoved] = useState<string[]>([])
  // Another one may have been added meanwhile.
  useEffect(() => void connect(), [])
  const remove = async (id: string) => {
    try {
      await api.revokeDevice(id)
      setRemoved((removed) => [...removed, id])
      await connect()
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
  return (
    <>
      {devices
        .filter(({ id }) => !removed.includes(id))
        .map(({ id, name, kind, lastUsedAt, current }) => (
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
  gap: { height: 16 },
  name: {
    flexDirection: "row",
    alignSelf: "center",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    minHeight: 44,
    marginTop: -14,
  },
  options: { marginHorizontal: -14 },
  ways: { gap: 6, paddingHorizontal: 4, paddingBottom: 4 },
  way: { flexDirection: "row", gap: 12 },
  shrinks: { flexShrink: 1 },
  maker: {
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 2,
  },
  languages: { paddingTop: 10, gap: 6 },
  all: { alignSelf: "flex-start", justifyContent: "center", minHeight: 44, paddingHorizontal: 4 },
  sign: { width: 24 },
  example: { paddingTop: 14, paddingHorizontal: 4 },
  instead: { paddingHorizontal: 14, paddingVertical: 8 },
  // Under the name above it.
  allowance: { marginTop: -8, paddingLeft: 48, paddingRight: 14, paddingBottom: 8 },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 48,
    paddingHorizontal: 18,
    paddingVertical: 7,
    ...pebble(25, 20),
  },
  device: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 48,
    paddingLeft: 14,
    paddingRight: 6,
    paddingVertical: 4,
  },
})
