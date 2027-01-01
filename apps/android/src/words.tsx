import type { LiveSettings } from "@sooth/client/live-settings"
import { readSnippet } from "@sooth/client/snippets"
import { readWords } from "@sooth/client/words"
import type { Snippet, WordsChange } from "@sooth/protocol"
import { WORDS_MAX } from "@sooth/protocol/models"
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { StyleSheet, View, type ViewStyle } from "react-native"
import { useConnection, useSettings, useSnippets } from "./account"
import { Icon } from "./icon"
import { colors } from "./look"
import type { SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { Columns, Held, Holds, Loading, StoneList, Tall, useUnder } from "./one-stone"
import { explain } from "./server"
import {
  Failure,
  Field,
  IconButton,
  Input,
  MAY_MOVE,
  pebble,
  Press,
  Problem,
  StoneFoot,
  useBack,
  useConfirm,
  Words,
} from "./ui"
import { NeedsKey } from "./unlock"

const NEAR_LIMIT = WORDS_MAX - 10

const NEW = "new snippet"
const idOf = ({ phrase }: Snippet) => `snippet ${phrase.toLowerCase()}`

/** A snippet that someone writes. */
export interface Draft {
  /** Its row. */
  id: string
  /** Without a phrase it is a new one. */
  old: Snippet
  typed: Snippet
  problem: { problem: string; field?: keyof Snippet } | null
  busy: boolean
  /** It couldn't be saved after someone had closed it, so its row opens it again. */
  kept: boolean
  /** As they were when it was opened. Saving it, or another device, may take its row away. */
  snippets: Snippet[]
}

interface Opening {
  openId: string | null
  setOpenId: Dispatch<SetStateAction<string | null>>
  /** The last one that was opened. */
  draft: Draft | null
  setDraft: Dispatch<SetStateAction<Draft | null>>
}

export function WordsScreen({ state, unlock, ...opening }: Opening & { state: SoothState; unlock: () => void }) {
  const { account, error, connect } = useConnection()
  if (account?.live) return <WordList live={account.live.settings} {...opening} />
  return (
    <Columns held={null}>
      <View style={[styles.instead, { paddingBottom: useUnder() + 8 }]}>
        {error ? (
          <Failure error={error} retry={connect} />
        ) : account && !state.unlocked ? (
          <NeedsKey what="Your words" unlock={unlock} />
        ) : (
          <Loading />
        )}
      </View>
    </Columns>
  )
}

function WordList({ live, openId, setOpenId, draft, setDraft }: Opening & { live: LiveSettings }) {
  const { words } = useSettings(live)
  const saved = useSnippets(live)
  const say = useNotice()
  const [newWord, setNewWord] = useState("")
  /** Null when someone isn't choosing several. */
  const [chosen, setChosen] = useState<string[] | null>(null)
  const change = (words: WordsChange) =>
    live.changeWords(words).catch((error: unknown) => {
      say({ text: `Your words weren’t saved. ${explain(error)}`, failed: true })
      throw error
    })
  const stop = () => {
    setChosen(null)
    setOpenId(null)
  }
  useBack(chosen !== null || openId !== null, stop)
  const choose = (word: string) => {
    setOpenId(null)
    setChosen([word])
  }
  // Some may be gone: removed here just now, or by another device.
  const left = chosen && words.filter((word) => chosen.includes(word))
  const picked = left?.length || !chosen?.length ? left : null
  const written = draft?.id === openId ? draft : null
  // An answer may come when another one is open, or none.
  const shown = useRef<Draft["old"] | null>(null)
  useEffect(() => {
    shown.current = written && written.old
    return () => void (shown.current = null)
  }, [written?.old])
  const snippets = written?.snippets ?? saved
  const items: { id: string; snippet?: Snippet }[] = [
    ...snippets.map((snippet) => ({ id: idOf(snippet), snippet })),
    { id: NEW },
    { id: "words" },
  ]
  const press = ({ id, snippet: old = { phrase: "", text: "" } }: (typeof items)[number]) => {
    if (id === openId) return
    setChosen(null)
    const again = draft?.id === id && draft.kept
    // Each has an `old` of its own, which tells it from others of the same row.
    const fresh = { id, old: { ...old }, typed: old, problem: null, busy: false }
    setDraft({ ...(again ? draft : fresh), kept: false, snippets: saved })
    setOpenId(id)
  }
  const edit = ({ old }: Draft, change: Partial<Draft>) =>
    setDraft((draft) => (draft?.old === old ? { ...draft, ...change } : draft))
  const attempt = async (draft: Draft, action: () => Promise<void>) => {
    const { old, typed } = draft
    edit(draft, { busy: true })
    try {
      await action()
      if (shown.current === old) setOpenId(null)
    } catch (error) {
      const kept = shown.current !== old
      edit(draft, { busy: false, problem: { problem: explain(error) }, kept })
      if (kept) say({ text: `“${old.phrase || typed.phrase}” wasn’t changed. ${explain(error)}`, failed: true })
    }
  }
  const hold = (draft: Draft, order: number) => (
    <SnippetForm
      key={draft.id}
      draft={draft}
      order={order}
      edit={(change) => edit(draft, change)}
      save={() => {
        const { old, typed } = draft
        const read = readSnippet(typed, live.getSnippets(), old)
        if ("problem" in read) return edit(draft, { problem: read })
        void attempt(draft, () => live.saveSnippet(read.snippet, old.phrase || undefined))
      }}
      remove={() => attempt(draft, () => live.removeSnippet(draft.old.phrase))}
      close={stop}
    />
  )
  return (
    <Columns held={written && hold(written, 0)}>
      <StoneList
        items={items}
        openId={written && written.id}
        press={(id) => press(items.find((item) => item.id === id)!)}
        low
        renderHeld={(_, order) => written && hold(written, order)}
        renderRow={({ id, snippet }, press) =>
          id === "words" ? (
            <View style={styles.words}>
              {words.map((word) =>
                picked ? (
                  <Choosable
                    key={word}
                    word={word}
                    checked={picked.includes(word)}
                    toggle={() =>
                      setChosen(picked.includes(word) ? picked.filter((other) => other !== word) : [...picked, word])
                    }
                  />
                ) : (
                  <Word
                    key={word}
                    word={word}
                    remove={() => change({ remove: [word] }).catch(() => {})}
                    choose={() => choose(word)}
                  />
                ),
              )}
              {!picked && <AddWord words={words} change={change} typed={newWord} type={setNewWord} />}
            </View>
          ) : (
            <Press
              style={styles.snippet}
              onPress={press}
              pressRetentionOffset={MAY_MOVE}
              accessibilityRole="button"
              accessibilityState={{ expanded: id === openId }}
              accessibilityHint={snippet ? undefined : "A phrase that Sooth writes as another text"}
            >
              {snippet ? (
                <Words numberOfLines={1} style={styles.phrase}>
                  {snippet.phrase}
                </Words>
              ) : (
                <Icon name="snippet" color="voice" size={20} />
              )}
              <Words color="quiet" numberOfLines={1} style={styles.fill}>
                {snippet ? snippet.text.replaceAll("\n", " ") : "Add a snippet"}
              </Words>
            </Press>
          )
        }
        header={
          <>
            {!words.length && !snippets.length && (
              <Words color="quiet" style={styles.line}>
                Sooth spells what you add here your way. A snippet writes a longer text when you say a phrase.
              </Words>
            )}
            {words.length >= NEAR_LIMIT && (
              <Words size="small" voice="firm" color="quiet" style={styles.line}>
                {words.length} of {WORDS_MAX} words used
              </Words>
            )}
          </>
        }
        footer={picked && <View style={styles.underPicked} />}
      />
      {picked && (
        <Picked
          key={picked.join()}
          count={picked.length}
          stop={stop}
          remove={() =>
            change({ remove: picked }).then(
              // By now someone may be doing something else.
              () => setChosen((now) => (now === chosen ? null : now)),
              () => {},
            )
          }
        />
      )}
    </Columns>
  )
}

function Word({ word, remove, choose }: { word: string; remove: () => Promise<unknown>; choose: () => void }) {
  const { busy, asking, button } = useConfirm({ asks: true, action: remove })
  const asks = busy || asking
  return (
    // TalkBack has the button in it, which does the same when it is held.
    <Press
      accessible={false}
      focusable={false}
      style={[styles.word, worn(word), asks && styles.asks]}
      onLongPress={choose}
    >
      <Words color={asks ? "onDanger" : "ink"} style={styles.text}>
        {word}
      </Words>
      <IconButton
        icon={asks ? "trash" : "close"}
        label={asks ? `Remove ${word} for good` : `Remove ${word}`}
        color={asks ? "onDanger" : "quiet"}
        size={asks ? 20 : 16}
        style={styles.end}
        hitSlop={3}
        {...button}
        onLongPress={choose}
        accessibilityHint="Hold to choose several"
        accessibilityLiveRegion="polite"
      />
    </Press>
  )
}

function Choosable({ word, checked, toggle }: { word: string; checked: boolean; toggle: () => void }) {
  return (
    <Press
      style={[styles.word, worn(word), checked && styles.checked]}
      onPress={toggle}
      accessibilityRole="checkbox"
      accessibilityLabel={word}
      accessibilityState={{ checked }}
    >
      <Words color={checked ? "onPrimary" : "ink"} style={styles.text}>
        {word}
      </Words>
      <View style={[styles.end, styles.centred]}>
        {checked ? <Icon name="tick" color="onPrimary" size={18} /> : <View style={styles.circle} />}
      </View>
    </Press>
  )
}

function Picked({ count, stop, remove }: { count: number; stop: () => void; remove: () => Promise<unknown> }) {
  const { busy, asking, button } = useConfirm({ asks: true, action: remove })
  const asks = busy || asking
  const what = `${count} ${count === 1 ? "word" : "words"}`
  return (
    <Holds id="picked" style={[styles.picked, { bottom: useUnder() + 4 }]}>
      <StoneFoot
        close={stop}
        tools={
          <IconButton
            icon="trash"
            label={asks ? `Remove ${what} for good` : `Remove ${what}`}
            color={asks ? "onDanger" : "ink"}
            style={asks && styles.asks}
            {...button}
            disabled={busy || !count}
          />
        }
      >
        <Words accessibilityLiveRegion="polite">{asks ? `Remove ${what}?` : `${count} selected`}</Words>
      </StoneFoot>
    </Holds>
  )
}

function SnippetForm(props: {
  draft: Draft
  order: number
  edit: (change: Partial<Draft>) => void
  save: () => void
  remove: () => Promise<void>
  close: () => void
}) {
  const { draft, order, edit, save, remove, close } = props
  const { id, old, typed, problem, busy } = draft
  const isNew = !old.phrase
  const { asking, button } = useConfirm({ asks: true, action: remove })
  const problemOf = (field: keyof Snippet) => (problem?.field === field ? problem.problem : null)
  return (
    <Held id={id} order={order} foot>
      <Tall>
        <View style={styles.form}>
          <Field
            label="When you say"
            problem={problemOf("phrase")}
            placeholder="my email address"
            value={typed.phrase}
            onChangeText={(phrase) => edit({ typed: { ...typed, phrase } })}
            autoFocus={isNew}
            autoCapitalize="none"
          />
          <Field
            label="Sooth writes"
            problem={problemOf("text")}
            placeholder="you@example.com"
            value={typed.text}
            onChangeText={(text) => edit({ typed: { ...typed, text } })}
            autoCapitalize="none"
            multiline
            style={styles.long}
          />
          <Problem>{problem && !problem.field ? problem.problem : null}</Problem>
        </View>
      </Tall>
      <StoneFoot
        close={close}
        closes="Close without saving"
        tools={
          <>
            {!isNew && (
              <IconButton
                icon="trash"
                label={asking ? "Remove this for good" : "Remove"}
                color={asking ? "onDanger" : "ink"}
                style={asking && styles.asks}
                {...button}
                disabled={busy}
              />
            )}
            <IconButton icon="tick" label="Save" color="ink" onPress={save} disabled={busy} />
          </>
        }
      >
        {/* It has its room before it is asked, so that the button stays where it is. */}
        {!isNew && (
          <Words style={styles.unasked} importantForAccessibility="no">
            Remove this?
          </Words>
        )}
        <Words style={styles.asked} accessibilityLiveRegion="polite">
          {asking && "Remove this?"}
        </Words>
      </StoneFoot>
    </Held>
  )
}

/** The last pebble is one to write on. */
function AddWord(props: {
  words: string[]
  change: (words: WordsChange) => Promise<unknown>
  typed: string
  type: Dispatch<SetStateAction<string>>
}) {
  const { words, change, typed, type } = props
  const [problem, setProblem] = useState<string | null>(null)
  const add = () => {
    const read = readWords(typed, words)
    if ("problem" in read) return setProblem(read.problem)
    if (!read.add.length) return
    setProblem(null)
    type("")
    // Someone may be writing the next one already.
    change(read).catch(() => type((now) => (now.trim() ? `${typed}, ${now}` : typed)))
  }
  return (
    <View style={styles.adds}>
      <View style={[styles.word, worn("add"), styles.add]}>
        <Input
          style={styles.field}
          accessibilityLabel="Add a name or term"
          placeholder="Add a name or term"
          value={typed}
          onChangeText={type}
          onSubmitEditing={add}
          submitBehavior="submit"
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
        />
        <IconButton
          icon="add"
          size={18}
          label="Add"
          color={typed.trim() ? "ink" : "quiet"}
          style={styles.end}
          onPress={add}
        />
      </View>
      <Problem>{problem}</Problem>
    </View>
  )
}

/** Every pebble is worn a little differently, and always the same way. */
function worn(word: string): ViewStyle {
  let hash = 7
  for (const character of word) hash = (hash * 31 + character.codePointAt(0)!) >>> 0
  const corner = (i: number, size: number) => size * (0.86 + ((hash >> (i * 4)) & 15) / 50)
  return {
    borderTopLeftRadius: corner(0, 22),
    borderTopRightRadius: corner(1, 22),
    borderBottomRightRadius: corner(2, 17),
    borderBottomLeftRadius: corner(3, 17),
  }
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  line: { paddingHorizontal: 14, paddingVertical: 8 },
  words: { flexDirection: "row", flexWrap: "wrap", gap: 5, paddingTop: 12, paddingHorizontal: 4 },
  word: {
    maxWidth: "100%",
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    backgroundColor: colors.raised,
  },
  adds: { flexGrow: 1, minWidth: 220 },
  add: { backgroundColor: colors.ground, borderWidth: 1, borderColor: colors.edge },
  text: { flexShrink: 1 },
  // As wide in every state, so that no word moves.
  end: { width: 40, height: 44 },
  centred: { alignItems: "center", justifyContent: "center" },
  circle: { width: 16, height: 16, borderWidth: 1.4, borderRadius: 8, borderColor: colors.quiet },
  asks: { backgroundColor: colors.danger },
  unasked: { opacity: 0 },
  asked: { ...StyleSheet.absoluteFill, left: 22 },
  checked: { backgroundColor: colors.primary },
  snippet: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    ...pebble(22, 18),
  },
  phrase: { width: "38%" },
  instead: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 20 },
  form: { gap: 14 },
  long: { maxHeight: 180 },
  picked: { position: "absolute", right: 6, left: 6, paddingHorizontal: 32, paddingTop: 4, paddingBottom: 10 },
  underPicked: { height: 92 },
  field: {
    flex: 1,
    minHeight: 42,
    paddingHorizontal: 0,
    paddingVertical: 8,
    backgroundColor: "transparent",
    borderWidth: 0,
  },
})
