import { excerpt, findInRecording } from "@sooth/client/find"
import { describeNew, SHORT_STATE, type Run } from "@sooth/client/runs"
import type { Take } from "@sooth/client/take-pages"
import { clock, day, duration, shortDuration } from "@sooth/client/time"
import type { OpenedRecording } from "@sooth/protocol"
import { useState, type ReactNode } from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"
import { colors, ColorsProvider, onStone, useWide } from "./look"
import { SaidText } from "./said-text"
import { Held, Tall } from "./one-stone"
import { alignment, Button, ConfirmButton, IconButton, MAY_MOVE, pebble, Press, StoneFoot, Switch, Words } from "./ui"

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
  /** The rest is null while only the server knows it. */
  raw: string | null
  cleanup: string | null
  durationMs: number | null
  take: Take | null
}

/** Puts the snippets in a text. */
export type Fill = (text: string) => string

/** A text in the list. When the stone has it that lies on it, or reaches for it on a wide screen. */
export function TakeRow(props: {
  item: Item
  query: string
  held: boolean
  run: Run | undefined
  fill: Fill
  press: () => void
}) {
  const { item, query, held, run, fill, press } = props
  const { createdAt, text, raw, durationMs } = item
  const { fontScale } = useWindowDimensions()
  const wide = useWide()
  const row = (
    <Press
      style={styles.row}
      onPress={press}
      pressRetentionOffset={MAY_MOVE}
      accessibilityRole="button"
      accessibilityState={wide ? { selected: held } : { expanded: held }}
    >
      <Words size="small" voice="firm" color="quiet" style={[styles.time, { width: 42 * fontScale }]} numberOfLines={1}>
        {clock(createdAt)}
      </Words>
      {text === null ? (
        <Words color="quiet" style={styles.text}>
          Can’t be opened
        </Words>
      ) : (
        <Preview text={fill(text)} raw={raw ?? ""} query={query} />
      )}
      {run ? (
        <Words size="small" voice="firm" color="voice" style={styles.time}>
          {SHORT_STATE[run.state]}
        </Words>
      ) : (
        durationMs !== null && <Length ms={durationMs} />
      )}
    </Press>
  )
  return held && wide ? <ColorsProvider value={onStone}>{row}</ColorsProvider> : row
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
      <Words voice="written" numberOfLines={2} style={[styles.text, alignment(text)]}>
        {text.slice(0, PREVIEW_LENGTH)}
      </Words>
    )
  }
  const { before, match, after } = excerpt(found, query, PREVIEW_LENGTH)
  const voice = found.voice === "said" ? ({ voice: "said", color: "voice" } as const) : ({ voice: "written" } as const)
  return (
    <Words {...voice} numberOfLines={2} style={[styles.text, alignment(before + match)]}>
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
  /** The server may have it, although it isn't here yet. */
  expected: boolean
  order: number
  /** Not when it is the one that a wide screen shows when nothing else is open. */
  close: (() => void) | undefined
  copied: boolean
  copy: (text: string) => void
  run: Run | undefined
  fill: Fill
  /** Keeps it for trying instructions on. */
  pin: ReactNode
  start: (take: OpenedRecording) => void
  stop: () => void
  keep: (take: OpenedRecording, run: Run & { state: "done" }) => Promise<void>
  drop: () => void
  remove: () => Promise<unknown>
}

/** What the stone holds: how it was said, how it was written, and what can be done with it. */
export function HeldTake(props: HeldProps) {
  const { item, expected, order, close, copied, copy, run, fill, pin, start, stop, keep, drop, remove } = props
  const { createdAt, durationMs, take } = item
  const opened = take?.opened ?? null
  /** What can be done with it has its place already. */
  const waits = expected && !take
  const [version, setVersion] = useState<Version>("new")
  const [busy, setBusy] = useState(false)
  const done = run?.state === "done" ? run : null
  const shown = done && version === "new" ? done.result : item
  const written = shown.text && fill(shown.text)

  const name = day(createdAt)
  const at = name === "Today" ? clock(createdAt) : `${name} ${clock(createdAt)}`
  const when = (
    <Words
      size="small"
      voice="firm"
      color="quiet"
      style={styles.when}
      accessibilityLabel={durationMs === null ? at : `${at}, ${duration(durationMs)}`}
    >
      {at}
      {durationMs !== null && `\u2002${shortDuration(durationMs)}`}
    </Words>
  )
  const deleteButton = (
    <ConfirmButton
      icon="trash"
      color="ink"
      label="Delete"
      question="Delete for good"
      action={remove}
      disabled={!take}
    />
  )

  if (written === null) {
    return (
      <Held id={item.id} order={order} foot close={close}>
        <Words>This one can’t be opened with your key. It may be damaged.</Words>
        <StoneFoot close={close} tools={deleteButton}>
          {when}
        </StoneFoot>
      </Held>
    )
  }
  /** Whether someone still has to choose. That scrolls along: it is too tall for a phone on its side. */
  const choice = done !== null && opened !== null
  const texts = (
    <>
      {shown.raw !== null && shown.text !== null && shown.raw !== shown.text && (
        <SaidText raw={shown.raw} text={shown.text} />
      )}
      <Words size={written.length > LONG ? "reading" : "held"} voice="written" selectable style={alignment(written)}>
        {written}
      </Words>
      {shown.cleanup === "failed" && (
        <Words size="small" voice="firm" color="quiet" style={styles.untidied}>
          Tidying up didn’t work this time, so some of this is exactly as you said it.
        </Words>
      )}
    </>
  )
  return (
    <Held id={item.id} order={order} foot={!choice} chews={run && !done} close={close}>
      {choice ? texts : <Tall>{texts}</Tall>}
      {choice ? (
        <View style={styles.choice} accessibilityLiveRegion="polite">
          <Words size="small" voice="firm" color="quiet">
            {describeNew(done)}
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
        <StoneFoot close={close} tools={<Button onPress={stop}>Cancel</Button>}>
          <Words size="small" voice="firm" color="quiet" accessibilityLiveRegion="polite">
            Transcribing again
          </Words>
        </StoneFoot>
      ) : (
        <StoneFoot
          close={close}
          tools={
            <>
              {(opened || waits) && (
                <IconButton
                  icon="again"
                  color="ink"
                  label="Transcribe again"
                  disabled={!opened}
                  onPress={() => {
                    setVersion("new")
                    start(opened!)
                  }}
                />
              )}
              {(take || waits) && deleteButton}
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
          <View style={styles.pinned}>
            {(opened || waits) && pin}
            {when}
          </View>
        </StoneFoot>
      )}
    </Held>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 10,
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 10,
    ...pebble(22, 18),
  },
  // On the line of the text's first words.
  time: { lineHeight: 22, fontVariant: ["tabular-nums"] },
  text: { flex: 1 },
  match: { backgroundColor: colors.edge },
  // Beside the time, as the mouth leaves no room for it at the other end.
  pinned: { flexDirection: "row", alignItems: "center", marginLeft: -12 },
  when: { flexShrink: 1, fontVariant: ["tabular-nums"] },
  untidied: { marginTop: 8 },
  choice: { gap: 10, marginTop: 14 },
  choices: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, marginHorizontal: -12 },
})
