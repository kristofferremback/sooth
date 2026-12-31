import type { LiveAccount } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import { clock, day } from "@sooth/client/time"
import { ABOUT_LATEST, NOTHING_TO_TRY, PIN_LABEL, type Try } from "@sooth/client/tries"
import type { SettingsPatch } from "@sooth/protocol"
import { INSTRUCTIONS_MAX_LENGTH } from "@sooth/protocol/models"
import { useSyncExternalStore, type Dispatch, type ReactNode, type SetStateAction } from "react"
import { Keyboard, StyleSheet, View } from "react-native"
import { useNotice } from "./notice"
import { Tall } from "./one-stone"
import { BeforeText } from "./said-text"
import { explain } from "./server"
import { Button, Field, FOOT, IconButton, StoneFoot, Words } from "./ui"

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
  const { settings, tries } = live
  const say = useNotice()
  const tried = useSyncExternalStore(tries.subscribe, tries.getState)
  const examples = useSyncExternalStore(settings.subscribe, settings.getExamples)
  const cleanupInstructions = (typed ?? saved).trim()
  const start = async () => {
    Keyboard.dismiss()
    try {
      if ((await tries.start({ cleanupInstructions })) === "none") say({ text: NOTHING_TO_TRY })
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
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
        {tried.tries.length > 0 && (
          // What was tried may not be what is in the field any more.
          <View style={[styles.tries, tried.change?.cleanupInstructions !== cleanupInstructions && styles.stale]}>
            {!examples.length && (
              <Words size="small" voice="firm" color="quiet">
                {ABOUT_LATEST}
              </Words>
            )}
            {tried.tries.map((one) => (
              <Tried key={one.id} one={one} settings={settings} />
            ))}
          </View>
        )}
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
        <Button style={styles.start} disabled={tried.busy} onPress={start} accessibilityLiveRegion="polite">
          {tried.busy ? "Trying" : "Try"}
        </Button>
      </StoneFoot>
    </>
  )
}

function Tried({ one: { id, createdAt, before, after, failed }, settings }: { one: Try; settings: LiveSettings }) {
  const when = `${day(createdAt)} ${clock(createdAt)}`
  return (
    <View>
      <View style={styles.about}>
        <Words size="small" voice="firm" color="quiet" style={styles.when}>
          {when}
          {after === before && ", stays the same"}
        </Words>
        <Pin id={id} settings={settings} when={when} />
      </View>
      {after !== before && <BeforeText before={before} after={after} />}
      {after !== null && (
        <Words size="reading" voice="written" selectable accessibilityLiveRegion="polite">
          {after}
        </Words>
      )}
      {failed && (
        <Words size="small" voice="firm" color="quiet" accessibilityLiveRegion="polite">
          Tidying up didn’t work this time. Try again.
        </Words>
      )}
    </View>
  )
}

/** Keeps a recording for trying instructions on. `when` tells it from the others on the screen. */
export function Pin({ id, settings, when }: { id: string; settings: LiveSettings; when?: string }) {
  const isPinned = useSyncExternalStore(settings.subscribe, settings.getExamples).includes(id)
  const say = useNotice()
  return (
    <IconButton
      icon={isPinned ? "pinned" : "pin"}
      color={isPinned ? "voice" : "quiet"}
      size={20}
      label={PIN_LABEL + (when ? `, ${when}` : "")}
      accessibilityState={{ selected: isPinned }}
      onPress={async () => {
        try {
          await (isPinned ? settings.removeExample(id) : settings.addExample(id))
          if (!isPinned) say({ text: "Your instructions will be tried on this one." })
        } catch (error) {
          say({ text: explain(error), failed: true })
        }
      }}
    />
  )
}

const styles = StyleSheet.create({
  field: { minHeight: 96, textAlignVertical: "top" },
  // Away from the corner of the stone.
  start: { marginLeft: 14 },
  tries: { gap: 12, marginTop: 16 },
  stale: { opacity: 0.45 },
  about: { flexDirection: "row", alignItems: "center", marginRight: -10 },
  when: { flex: 1 },
})
