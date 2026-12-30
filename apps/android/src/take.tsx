import { excerpt, findInRecording } from "@sooth/client/find"
import { describeNew, SHORT_STATE, type Run } from "@sooth/client/runs"
import type { Take } from "@sooth/client/take-pages"
import { clock, day, duration, shortDuration } from "@sooth/client/time"
import type { OpenedRecording } from "@sooth/protocol"
import { useState } from "react"
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native"
import { Icon } from "./icon"
import { colors } from "./look"
import { SaidText } from "./said-text"
import { Button, ConfirmButton, IconButton, Press, StoneFoot, Switch, Words } from "./ui"

/** Beyond this the stone sets a text smaller. */
const LONG = 280
/** More than fits in the lines of a row. */
const PREVIEW_LENGTH = 600

/** One that the phone wrote itself, one from the server, or both. */
export interface Item {
  id: string
  createdAt: number
  /** Null when the recovery key doesn't open it. */
  text: string | null
  take: Take | null
}

/** Puts the snippets in a text. */
export type Fill = (text: string) => string

/** A text in the list. `held` when the stone has it, and one that `opens` is then the first line of the stone. */
export function TakeRow(props: {
  item: Item
  query: string
  opens: boolean
  held: boolean
  run: Run | undefined
  fill: Fill
  press: () => void
}) {
  const { item, query, opens, held, run, fill, press } = props
  const { createdAt, text, take } = item
  const isOpen = opens && held
  const { fontScale } = useWindowDimensions()
  return (
    <Press
      style={[styles.row, isOpen ? styles.open : held && styles.held]}
      onPress={press}
      accessibilityRole="button"
      accessibilityState={opens ? { expanded: held } : { selected: held }}
    >
      <Words size="small" voice="firm" color="quiet" style={[styles.time, { width: 42 * fontScale }]} numberOfLines={1}>
        {clock(createdAt)}
      </Words>
      {isOpen ? (
        <View style={styles.fold}>
          <Icon name="fold" size={18} color="quiet" />
        </View>
      ) : text === null ? (
        <Words color="quiet" style={styles.text}>
          Can’t be opened
        </Words>
      ) : (
        <Preview text={fill(text)} raw={take?.opened?.raw ?? ""} query={query} />
      )}
      {run ? (
        <Words size="small" voice="firm" color="voice" style={styles.time}>
          {SHORT_STATE[run.state]}
        </Words>
      ) : (
        take && <Length ms={take.durationMs} />
      )}
    </Press>
  )
}

function Length({ ms }: { ms: number }) {
  return (
    <Words size="small" voice="firm" color="quiet" style={styles.time} accessibilityLabel={duration(ms)}>
      {shortDuration(ms)}
    </Words>
  )
}

/** The start of the take, or the part that was searched for in the voice it was found in. */
function Preview({ text, raw, query }: { text: string; raw: string; query: string }) {
  const found = query ? findInRecording({ text, raw }, query) : null
  if (!found) {
    return (
      <Words voice="written" numberOfLines={2} style={styles.text}>
        {text.slice(0, PREVIEW_LENGTH)}
      </Words>
    )
  }
  const { before, match, after } = excerpt(found, query, PREVIEW_LENGTH)
  const voice = found.voice === "said" ? ({ voice: "said", color: "voice" } as const) : ({ voice: "written" } as const)
  return (
    <Words {...voice} numberOfLines={2} style={styles.text}>
      {before}
      <Words {...voice} style={styles.match}>
        {match}
      </Words>
      {after}
    </Words>
  )
}

const VERSIONS = [
  { id: "old", name: "Old" },
  { id: "new", name: "New" },
] as const
type Version = (typeof VERSIONS)[number]["id"]

interface HeldProps {
  item: Item
  /** When it is in the list, which says when it was said and how long it is. */
  close: (() => void) | undefined
  copied: boolean
  copy: (text: string) => void
  run: Run | undefined
  fill: Fill
  start: (take: OpenedRecording) => void
  stop: () => void
  keep: (take: OpenedRecording, run: Run & { state: "done" }) => Promise<void>
  drop: () => void
  remove: () => Promise<unknown>
}

/** What the stone holds: how it was said, how it was written, and what can be done with it. */
export function HeldTake({ item, close, copied, copy, run, fill, start, stop, keep, drop, remove }: HeldProps) {
  const { createdAt, text, take } = item
  const opened = take?.opened ?? null
  const [version, setVersion] = useState<Version>("new")
  const [busy, setBusy] = useState(false)
  const done = run?.state === "done" ? run : null
  const shown = done && version === "new" ? done.result : opened
  const marked = shown?.text ?? text
  const written = marked && fill(marked)

  const name = day(createdAt)
  const at = name === "Today" ? clock(createdAt) : `${name} ${clock(createdAt)}`
  const when = !close && (
    <Words
      size="small"
      voice="firm"
      color="quiet"
      style={styles.when}
      accessibilityLabel={take ? `${at}, ${duration(take.durationMs)}` : at}
    >
      {at}
      {take && `\u2002${shortDuration(take.durationMs)}`}
    </Words>
  )
  const deleteButton = (
    <ConfirmButton icon="trash" color="ink" label="Delete" question="Delete for good" action={remove} />
  )

  if (written === null) {
    return (
      <>
        <Words>This one can’t be opened with your key. It may be damaged.</Words>
        <StoneFoot tools={deleteButton}>{when}</StoneFoot>
      </>
    )
  }
  const texts = (
    <>
      {shown && shown.raw !== shown.text && <SaidText raw={shown.raw} text={shown.text} />}
      <Words size={written.length > LONG ? "reading" : "held"} voice="written" selectable>
        {written}
      </Words>
      {shown?.cleanup === "failed" && (
        <Words size="small" voice="firm" color="quiet" style={styles.untidied}>
          Tidying up didn’t work this time, so some of this is exactly as you said it.
        </Words>
      )}
    </>
  )
  return (
    <>
      {close ? (
        // A shortcut for the finger: the button for it is the line above. Holding selects.
        <Pressable accessible={false} onPress={close} onLongPress={() => {}}>
          {texts}
        </Pressable>
      ) : (
        <ScrollView style={styles.texts} persistentScrollbar>
          {texts}
        </ScrollView>
      )}
      {done && opened ? (
        <View style={styles.choice} accessibilityLiveRegion="polite">
          <Words size="small" voice="firm" color="quiet">
            {describeNew(done.settings)}
          </Words>
          <Switch label="Which text" options={VERSIONS} value={version} onChange={setVersion} />
          <View style={styles.choices}>
            <Button disabled={busy} onPress={drop}>
              Keep the old one
            </Button>
            <Button
              primary
              disabled={busy}
              onPress={() => {
                setBusy(true)
                void keep(opened, done).finally(() => setBusy(false))
              }}
            >
              Use the new text
            </Button>
          </View>
        </View>
      ) : run ? (
        <StoneFoot expression="chewing" tools={<Button onPress={stop}>Cancel</Button>}>
          <Words size="small" voice="firm" color="quiet" accessibilityLiveRegion="polite">
            Transcribing again
          </Words>
        </StoneFoot>
      ) : (
        <StoneFoot
          tools={
            <>
              {opened && (
                <IconButton
                  icon="again"
                  color="ink"
                  label="Transcribe again"
                  onPress={() => {
                    setVersion("new")
                    start(opened)
                  }}
                />
              )}
              {take && deleteButton}
              <IconButton
                icon={copied ? "tick" : "copy"}
                color={copied ? "voice" : "ink"}
                label={copied ? "Copied" : "Copy"}
                onPress={() => copy(written)}
                accessibilityLiveRegion="polite"
              />
            </>
          }
        >
          {when}
        </StoneFoot>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 10,
    minHeight: 48,
    marginHorizontal: 6,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: 18,
  },
  held: { backgroundColor: colors.dock },
  open: { alignItems: "center", marginHorizontal: 0, paddingHorizontal: 0, paddingVertical: 0 },
  fold: { flex: 1, alignItems: "center" },
  // On the line of the text's first words.
  time: { lineHeight: 22, fontVariant: ["tabular-nums"] },
  text: { flex: 1 },
  match: { backgroundColor: colors.edge },
  when: { fontVariant: ["tabular-nums"] },
  texts: { flexGrow: 0, flexShrink: 1 },
  untidied: { marginTop: 8 },
  choice: { gap: 10, marginTop: 12, paddingBottom: 8 },
  choices: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", paddingLeft: 12 },
})
