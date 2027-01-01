import { useRef, useState } from "react"
import { StyleSheet, View } from "react-native"
import { useConnection } from "./account"
import NativeSooth from "./NativeSooth"
import { explain, openWeb, server } from "./server"
import { useUnder } from "./one-stone"
import { Button, Failure, Field, Problem, Screen, Title, useBack, Words } from "./ui"

/** In the place of what this phone can't open yet. */
export function NeedsKey({ what, unlock }: { what: string; unlock: () => void }) {
  const { account } = useConnection()
  const [problem, setProblem] = useState<string | null>(null)
  if (!account) return null
  return account.me.publicKey ? (
    <>
      <Words style={styles.why}>{what} are encrypted. This phone needs your recovery key to open them.</Words>
      <Button primary onPress={unlock}>
        Enter your recovery key
      </Button>
    </>
  ) : (
    <>
      <Words style={styles.why}>First make your recovery key on the web. It encrypts what you say, and only you have it.</Words>
      <Problem>{problem}</Problem>
      <Button primary onPress={async () => setProblem(await openWeb(`${server}/app`))} accessibilityHint="Opens in your browser">
        Make your recovery key
      </Button>
    </>
  )
}

/** The key is in the person's hands only, so the phone has to be given it once. */
export function Unlock({ close }: { close: () => void }) {
  const { account, error, connect } = useConnection()
  // Not given back to the field, which would lose characters when they come quickly.
  const typed = useRef("")
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useBack(true, close)

  const open = async () => {
    const { id, publicKey, email } = account!.me
    setBusy(true)
    try {
      const answer = await NativeSooth.unlock(id, publicKey!, typed.current)
      if (answer === "OPEN") return close()
      setProblem(
        answer === "INVALID"
          ? "That isn’t a whole recovery key. Check for missing or mistyped characters."
          : `That key is for another account. Look for the one you saved for ${email}.`,
      )
    } catch (error) {
      setProblem(explain(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Screen contentContainerStyle={[styles.low, { paddingBottom: useUnder() + 16 }]}>
      <Title>Enter your recovery key</Title>
      <Words style={styles.why}>
        What you’ve said, your words and your settings are encrypted with the key you saved when you first signed in on the
        web. This phone asks for it once, and never sends it anywhere.
      </Words>
      {/* As a visible password no keyboard learns it, and the bubble stays away. */}
      <Field
        label="Recovery key"
        problem={problem}
        multiline
        autoFocus
        onChangeText={(text) => (typed.current = text)}
        keyboardType="visible-password"
        autoCapitalize="characters"
        autoCorrect={false}
        spellCheck={false}
        style={styles.key}
      />
      {error !== null && !account && <Failure error={error} retry={connect} />}
      <View style={styles.buttons}>
        <Button primary disabled={busy || !account} onPress={() => void open()}>
          Unlock
        </Button>
        <Button onPress={close}>Back</Button>
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  low: { justifyContent: "flex-end" },
  why: { marginBottom: 16, maxWidth: 560 },
  key: { fontFamily: "monospace", minHeight: 104, textAlignVertical: "top" },
  buttons: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8, marginTop: 24 },
})
