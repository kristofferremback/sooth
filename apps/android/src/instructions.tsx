import type { LiveAccount } from "@sooth/client/live-account"
import type { SettingsPatch } from "@sooth/protocol"
import { INSTRUCTIONS_MAX_LENGTH } from "@sooth/protocol/models"
import type { Dispatch, ReactNode, SetStateAction } from "react"
import { StyleSheet } from "react-native"
import { Tall } from "./one-stone"
import { useTries } from "./tries"
import { Field, FOOT, IconButton, StoneFoot } from "./ui"

/** What someone wants from the tidy-up. They can see what it does to their own recordings before they save it. */
export function Instructions(props: {
  name: ReactNode
  live: LiveAccount
  saved: string
  /** Null when they are as they were. */
  typed: string | null
  type: Dispatch<SetStateAction<string | null>>
  /** Whether it was saved. */
  change: (patch: SettingsPatch) => Promise<boolean>
  close: () => void
}) {
  const { name, live, saved, typed, type, change, close } = props
  const cleanupInstructions = (typed ?? saved).trim()
  const tries = useTries(live, { cleanupInstructions })
  const save = async () => {
    close()
    // Someone may have gone on writing.
    if (await change({ cleanupInstructions })) type((now) => (now === typed ? null : now))
  }
  return (
    <>
      <Tall under={FOOT}>
        {name}
        <Field
          label="How should your text turn out?"
          problem={null}
          multiline
          maxLength={INSTRUCTIONS_MAX_LENGTH}
          placeholder="In WhatsApp, write in lowercase."
          value={typed ?? saved}
          onChangeText={(text) => type(text === saved ? null : text)}
          autoCapitalize="sentences"
          style={styles.field}
        />
        {tries.list}
      </Tall>
      <StoneFoot
        close={close}
        tools={
          <IconButton
            icon="tick"
            color="ink"
            label="Save instructions"
            disabled={cleanupInstructions === saved}
            onPress={save}
          />
        }
      >
        {tries.button}
      </StoneFoot>
    </>
  )
}

const styles = StyleSheet.create({
  field: { minHeight: 96, textAlignVertical: "top" },
})
