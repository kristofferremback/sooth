import type { LiveSettings } from "@sooth/client/live-settings"
import { readWords } from "@sooth/client/words"
import type { WordsChange } from "@sooth/protocol"
import { WORDS_MAX } from "@sooth/protocol/models"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { AboveStone } from "./above-stone"
import { useConnection, useSettings } from "./account"
import { Icon } from "./icon"
import { colors, onStone } from "./look"
import type { SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { explain } from "./server"
import {
  Failure,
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
  const say = useNotice()
  /** Null when someone isn't choosing several. */
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [typed, setTyped] = useState("")
  const change = (words: WordsChange) =>
    live.changeWords(words).catch((error: unknown) => {
      say({ text: `Your words weren’t saved. ${explain(error)}`, failed: true })
      throw error
    })
  useBack(chosen !== null, () => setChosen(null))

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
            stop={() => setChosen(null)}
            remove={() => change({ remove: picked }).then(() => setChosen(null), () => {})}
          />
        ) : (
          <AddWord words={words} change={change} typed={typed} type={setTyped} />
        )
      }
    >
      <LowScroll>
        {!words.length && (
          <Words color="quiet" style={styles.line}>
            Sooth spells what you add here your way.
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
                choose={() => setChosen([word])}
              />
            ),
          )}
        </View>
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

function AddWord(props: {
  words: string[]
  change: (words: WordsChange) => Promise<unknown>
  typed: string
  type: (text: string) => void
}) {
  const { words, change, typed, type } = props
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
  bar: { flexDirection: "row", alignItems: "center", minHeight: 48, marginTop: -8 },
  field: { flex: 1, borderBottomWidth: 0, fontSize: 19, lineHeight: 25 },
  atStart: { marginLeft: -12, marginRight: 4 },
  atEnd: { marginRight: -10 },
})
