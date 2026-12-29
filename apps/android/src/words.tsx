import { readWords } from "@sooth/client/words"
import type { LiveSettings } from "@sooth/client/live-settings"
import type { WordsChange } from "@sooth/protocol"
import { WORDS_MAX } from "@sooth/protocol/models"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { useConnection, useSettings } from "./account"
import { colors } from "./look"
import type { SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { explain } from "./server"
import { Button, Failure, Field, Loading, Press, Screen, Title, Words } from "./ui"
import { NeedsKey } from "./unlock"

const NEAR_LIMIT = WORDS_MAX - 10

export function WordsScreen({ state, unlock }: { state: SoothState; unlock: () => void }) {
  const { account, error, connect } = useConnection()
  return (
    <Screen>
      <Title>Words</Title>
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
      <Words style={styles.why}>
        Names and terms to spell your way. {words.length > 0 && "Press one to remove it."}
      </Words>
      <Field
        label="Add words, separated by commas"
        problem={problem}
        value={typed}
        onChangeText={setTyped}
        onSubmitEditing={add}
        submitBehavior="submit"
        returnKeyType="done"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
      />
      <Button primary style={styles.add} onPress={add}>
        Add
      </Button>
      {words.length >= NEAR_LIMIT && (
        <Words color="quiet" style={styles.used}>
          {words.length} of {WORDS_MAX} words used
        </Words>
      )}
      <View style={styles.words}>
        {words.map((word) => (
          <Press
            key={word.toLowerCase()}
            style={styles.word}
            onPress={() => remove(word)}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${word}`}
          >
            <Words size="take" voice="written">
              {word}
            </Words>
          </Press>
        ))}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  why: { marginBottom: 24, maxWidth: 560 },
  add: { marginTop: 16 },
  used: { marginTop: 24 },
  words: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 28 },
  word: {
    minHeight: 48,
    minWidth: 48,
    maxWidth: "100%",
    justifyContent: "center",
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 24,
    backgroundColor: colors.lifted,
  },
})
