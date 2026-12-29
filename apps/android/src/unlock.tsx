import { useRef, useState } from "react"
import { StyleSheet, View } from "react-native"
import { useConnection } from "./account"
import NativeSooth from "./NativeSooth"
import { explain } from "./server"
import { Button, Failure, Field, Screen, Title, useBack, Words } from "./ui"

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
    <Screen>
      <Title>Enter your recovery key</Title>
      <Words style={styles.why}>
        Your takes are locked with the key you saved when you first signed in on the web. This phone asks for it once,
        and never sends it anywhere.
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
          Open my takes
        </Button>
        <Button onPress={close}>Back</Button>
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  why: { marginBottom: 24, maxWidth: 560 },
  key: { fontFamily: "monospace", minHeight: 104, textAlignVertical: "top" },
  buttons: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8, marginTop: 24 },
})
