import { readWords } from "@sooth/client/words"
import type { LiveSettings } from "@sooth/client/live-settings"
import type { WordsChange } from "@sooth/protocol"
import { WORDS_MAX } from "@sooth/protocol/models"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { useConnection, useSettings } from "./account"
import { sizes } from "./look"
import type { SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { explain } from "./server"
import { Failure, IconButton, Input, Loading, Problem, Screen, Words } from "./ui"
import { NeedsKey } from "./unlock"

const NEAR_LIMIT = WORDS_MAX - 10

export function WordsScreen({ state, unlock }: { state: SoothState; unlock: () => void }) {
  const { account, error, connect } = useConnection()
  return (
    <Screen>
      {account?.live ? (
        <WordList live={account.live.settings} />
      ) : error ? (
        <Failure error={error} retry={connect} />
      ) : account && !state.unlocked ? (
        <NeedsKey what="Your words" unlock={unlock} />
      ) : (
        <Loading />
      )}
    </Screen>
  )
}

function WordList({ live }: { live: LiveSettings }) {
  const { words } = useSettings(live)
  const say = useNotice()
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const change = (words: WordsChange) =>
    live.changeWords(words).catch((error: unknown) => {
      say({ text: `Your words weren’t saved. ${explain(error)}`, failed: true })
      throw error
    })

  const add = () => {
    const read = readWords(typed, words)
    if ("problem" in read) return setProblem(read.problem)
    if (!read.add.length) return
    setProblem(null)
    setTyped("")
    change(read).catch(() => setTyped(typed))
  }
  const remove = (word: string) => {
    say({ text: `Removed ${word}`, undo: () => void change({ add: [word] }).catch(() => {}) })
    change({ remove: [word] }).catch(() => {})
  }
  return (
    <>
      <View style={styles.add}>
        <Input
          style={[sizes.reading, styles.field]}
          accessibilityLabel="Add a name or term"
          placeholder="Add a name or term"
          value={typed}
          onChangeText={setTyped}
          onSubmitEditing={add}
          submitBehavior="submit"
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
        />
        <IconButton icon="add" label="Add" color={typed.trim() ? "ink" : "quiet"} style={styles.atEnd} onPress={add} />
      </View>
      <Problem>{problem}</Problem>
      {!words.length && <Words style={styles.used}>Sooth spells what you add here your way.</Words>}
      {words.length >= NEAR_LIMIT && (
        <Words color="quiet" style={styles.used}>
          {words.length} of {WORDS_MAX} words used
        </Words>
      )}
      <View style={styles.words}>
        {words.map((word) => (
          <View key={word.toLowerCase()} style={styles.word}>
            <Words size="word" voice="written" style={styles.field}>
              {word}
            </Words>
            <IconButton
              icon="close"
              label={`Remove ${word}`}
              size={18}
              style={styles.atEnd}
              onPress={() => remove(word)}
            />
          </View>
        ))}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  add: { flexDirection: "row", alignItems: "center", gap: 12 },
  field: { flex: 1 },
  atEnd: { marginRight: -12 },
  used: { marginTop: 24 },
  words: { marginTop: 28 },
  word: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52 },
})
