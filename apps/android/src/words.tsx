import type { LiveSettings } from "@sooth/client/live-settings"
import { readSnippet } from "@sooth/client/snippets"
import { readWords } from "@sooth/client/words"
import type { Snippet, WordsChange } from "@sooth/protocol"
import { WORDS_MAX } from "@sooth/protocol/models"
import { useState } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import { AboveStone } from "./above-stone"
import { useConnection, useSettings, useSnippets } from "./account"
import { Icon } from "./icon"
import { colors, onStone } from "./look"
import type { SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { explain } from "./server"
import {
  Failure,
  Field,
  IconButton,
  Input,
  LowScroll,
  Press,
  Problem,
  StoneFoot,
  useBack,
  useConfirm,
  Words,
} from "./ui"
import { NeedsKey } from "./unlock"

const NEAR_LIMIT = WORDS_MAX - 10

export function WordsScreen({ state, unlock }: { state: SoothState; unlock: () => void }) {
  const { account, error, connect } = useConnection()
  if (account?.live) return <WordList live={account.live.settings} />
  return (
    <AboveStone
      stone={
        error ? (
          <Failure error={error} retry={connect} />
        ) : account && !state.unlocked ? (
          <NeedsKey what="Your words" unlock={unlock} />
        ) : (
          <StoneFoot expression="chewing" />
        )
      }
    >
      {null}
    </AboveStone>
  )
}

function WordList({ live }: { live: LiveSettings }) {
  const { words } = useSettings(live)
  const snippets = useSnippets(live)
  const say = useNotice()
  /** Null when someone isn't choosing several. */
  const [chosen, setChosen] = useState<string[] | null>(null)
  /** The snippet in the stone. Without a phrase it is a new one. */
  const [open, setOpen] = useState<Snippet | null>(null)
  const [typed, setTyped] = useState("")
  const change = (words: WordsChange) =>
    live.changeWords(words).catch((error: unknown) => {
      say({ text: `Your words weren’t saved. ${explain(error)}`, failed: true })
      throw error
    })
  const stop = () => {
    setChosen(null)
    setOpen(null)
  }
  useBack(chosen !== null || open !== null, stop)
  const choose = (word: string) => {
    setOpen(null)
    setChosen([word])
  }

  // Some may be gone: removed here just now, or by another device.
  const left = chosen && words.filter((word) => chosen.includes(word))
  const picked = left?.length || !chosen?.length ? left : null
  return (
    <AboveStone
      stone={
        picked ? (
          <Picked
            key={picked.join()}
            count={picked.length}
            stop={stop}
            remove={() => change({ remove: picked }).then(stop, () => {})}
          />
        ) : open ? (
          <SnippetForm key={open.phrase} old={open} live={live} close={stop} />
        ) : (
          <AddWord
            words={words}
            change={change}
            typed={typed}
            type={setTyped}
            addSnippet={() => setOpen({ phrase: "", text: "" })}
          />
        )
      }
    >
      <LowScroll>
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
        </View>
        {!picked &&
          snippets.map((snippet) => (
            <Press
              key={snippet.phrase.toLowerCase()}
              style={[styles.snippet, open?.phrase === snippet.phrase && styles.open]}
              onPress={() => setOpen(snippet)}
              accessibilityRole="button"
              accessibilityState={{ selected: open?.phrase === snippet.phrase }}
            >
              <Words numberOfLines={1}>{snippet.phrase}</Words>
              <Words size="small" voice="firm" color="quiet" numberOfLines={1}>
                {snippet.text}
              </Words>
            </Press>
          ))}
      </LowScroll>
    </AboveStone>
  )
}

function Word({ word, remove, choose }: { word: string; remove: () => Promise<unknown>; choose: () => void }) {
  const { busy, asking, button } = useConfirm({ asks: true, action: remove })
  const asks = busy || asking
  return (
    // TalkBack has the button in it, which does the same when it is held.
    <Press accessible={false} focusable={false} style={[styles.word, asks && styles.asks]} onLongPress={choose}>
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
      style={[styles.word, checked && styles.checked]}
      onPress={toggle}
      accessibilityRole="checkbox"
      accessibilityLabel={word}
      accessibilityState={{ checked }}
    >
      <Words color={checked ? "onVoice" : "ink"} style={styles.text}>
        {word}
      </Words>
      <View style={[styles.end, styles.centred]}>
        {checked ? <Icon name="tick" color="onVoice" size={18} /> : <View style={styles.circle} />}
      </View>
    </Press>
  )
}

function Picked({ count, stop, remove }: { count: number; stop: () => void; remove: () => Promise<unknown> }) {
  const { busy, asking, button } = useConfirm({ asks: true, action: remove })
  const asks = busy || asking
  const what = `${count} ${count === 1 ? "word" : "words"}`
  return (
    <View style={styles.bar}>
      <IconButton icon="close" label="Stop choosing" color="ink" style={styles.atStart} onPress={stop} />
      <Words size="reading" style={styles.fill} accessibilityLiveRegion="polite">
        {asks ? `Remove ${what}?` : `${count} selected`}
      </Words>
      <IconButton
        icon="trash"
        label={asks ? `Remove ${what} for good` : `Remove ${what}`}
        color={asks ? "onDanger" : "ink"}
        style={[styles.atEnd, asks && styles.asks]}
        {...button}
        disabled={busy || !count}
      />
    </View>
  )
}

function SnippetForm({ old, live, close }: { old: Snippet; live: LiveSettings; close: () => void }) {
  const [phrase, setPhrase] = useState(old.phrase)
  const [text, setText] = useState(old.text)
  const [problem, setProblem] = useState<{ problem: string; field?: keyof Snippet } | null>(null)
  const [busy, setBusy] = useState(false)
  const isNew = !old.phrase
  const attempt = (action: () => Promise<void>) => {
    setBusy(true)
    return action().then(close, (error: unknown) => {
      setProblem({ problem: explain(error) })
      setBusy(false)
    })
  }
  const { asking, button } = useConfirm({ asks: true, action: () => attempt(() => live.removeSnippet(old.phrase)) })
  const save = () => {
    const read = readSnippet({ phrase, text }, live.getSnippets(), old)
    if ("problem" in read) return setProblem(read)
    void attempt(() => live.saveSnippet(read.snippet, old.phrase || undefined))
  }
  const problemOf = (field: keyof Snippet) => (problem?.field === field ? problem.problem : null)
  return (
    <>
      <ScrollView style={styles.fields} contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Field
          label="When you say"
          problem={problemOf("phrase")}
          placeholder="my email address"
          value={phrase}
          onChangeText={setPhrase}
          autoFocus={isNew}
          autoCapitalize="none"
        />
        <Field
          label="Sooth writes"
          problem={problemOf("text")}
          placeholder="you@example.com"
          value={text}
          onChangeText={setText}
          autoCapitalize="none"
          multiline
          style={styles.long}
        />
        <Problem>{problem && !problem.field ? problem.problem : null}</Problem>
      </ScrollView>
      <View style={[styles.bar, styles.under]}>
        <IconButton icon="close" label="Close without saving" color="ink" style={styles.atStart} onPress={close} />
        <Words size="reading" style={styles.fill} accessibilityLiveRegion="polite">
          {asking && "Remove this?"}
        </Words>
        {!isNew && (
          <IconButton
            icon="trash"
            label={asking ? "Remove this for good" : "Remove"}
            color={asking ? "onDanger" : "ink"}
            style={asking && styles.asks}
            {...button}
          />
        )}
        <IconButton icon="tick" label="Save" color="ink" style={styles.atEnd} onPress={save} disabled={busy} />
      </View>
    </>
  )
}

function AddWord(props: {
  words: string[]
  change: (words: WordsChange) => Promise<unknown>
  typed: string
  type: (text: string) => void
  addSnippet: () => void
}) {
  const { words, change, typed, type, addSnippet } = props
  const [problem, setProblem] = useState<string | null>(null)
  const add = () => {
    const read = readWords(typed, words)
    if ("problem" in read) return setProblem(read.problem)
    if (!read.add.length) return
    setProblem(null)
    type("")
    change(read).catch(() => type(typed))
  }
  return (
    <>
      <Problem>{problem}</Problem>
      <View style={styles.bar}>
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
          icon="snippet"
          label="Add a snippet: a phrase that Sooth writes as another text"
          color="ink"
          onPress={addSnippet}
        />
        <IconButton icon="add" label="Add" color={typed.trim() ? "ink" : "quiet"} style={styles.atEnd} onPress={add} />
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  line: { paddingHorizontal: 14, paddingVertical: 8 },
  words: { flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 8 },
  word: {
    maxWidth: "100%",
    minHeight: 42,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 15,
    borderRadius: 21,
    backgroundColor: colors.raised,
  },
  text: { flexShrink: 1 },
  // As wide in every state, so that no word moves.
  end: { width: 40, height: 42 },
  centred: { alignItems: "center", justifyContent: "center" },
  circle: { width: 16, height: 16, borderWidth: 1.4, borderRadius: 8, borderColor: colors.quiet },
  asks: { backgroundColor: colors.danger },
  checked: { backgroundColor: onStone.voice },
  snippet: {
    minHeight: 48,
    justifyContent: "center",
    marginHorizontal: 6,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 18,
  },
  open: { backgroundColor: colors.dock },
  fields: { flexGrow: 0, flexShrink: 1 },
  form: { gap: 10 },
  long: { maxHeight: 140, paddingHorizontal: 0, borderWidth: 0, borderBottomWidth: 1, borderRadius: 0 },
  under: { marginTop: 4 },
  bar: { flexDirection: "row", alignItems: "center", minHeight: 48, marginTop: -8 },
  field: { flex: 1, borderBottomWidth: 0, fontSize: 19, lineHeight: 25 },
  atStart: { marginLeft: -12, marginRight: 4 },
  atEnd: { marginRight: -10 },
})
