import type { LiveAccount } from "@sooth/client/live-account"
import type { LiveSettings } from "@sooth/client/live-settings"
import { clock, day } from "@sooth/client/time"
import { ABOUT_LATEST, NOTHING_TO_TRY, PIN_LABEL, type Try, type TriedChange } from "@sooth/client/tries"
import { useSyncExternalStore } from "react"
import { Keyboard, StyleSheet, View } from "react-native"
import { useNotice } from "./notice"
import { BeforeText } from "./said-text"
import { explain } from "./server"
import { alignment, Button, IconButton, Words } from "./ui"

/** What a change to the tidy-up does to someone's own recordings, before they save it. */
export function useTries({ settings, tries }: LiveAccount, change: TriedChange) {
  const say = useNotice()
  const tried = useSyncExternalStore(tries.subscribe, tries.getState)
  const examples = useSyncExternalStore(settings.subscribe, settings.getExamples)
  const start = async () => {
    Keyboard.dismiss()
    try {
      if ((await tries.start(change)) === "none") say({ text: NOTHING_TO_TRY })
    } catch (error) {
      say({ text: explain(error), failed: true })
    }
  }
  const isStale = JSON.stringify(tried.change) !== JSON.stringify(change)
  return {
    button: (
      <Button style={styles.start} disabled={tried.busy} onPress={start} accessibilityLiveRegion="polite">
        {tried.busy ? "Trying" : "Try"}
      </Button>
    ),
    list: tried.tries.length > 0 && (
      <View style={[styles.tries, isStale && styles.stale]}>
        {!examples.length && (
          <Words size="small" voice="firm" color="quiet">
            {ABOUT_LATEST}
          </Words>
        )}
        {tried.tries.map((one) => (
          <Tried key={one.id} one={one} settings={settings} />
        ))}
      </View>
    ),
  }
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
        <Words size="reading" voice="written" selectable style={alignment(after)} accessibilityLiveRegion="polite">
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
  // Away from the corner of the stone.
  start: { marginLeft: 14 },
  tries: { gap: 12, marginTop: 16 },
  stale: { opacity: 0.45 },
  about: { flexDirection: "row", alignItems: "center", marginRight: -10 },
  when: { flex: 1 },
})
