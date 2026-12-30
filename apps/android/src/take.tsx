import { excerpt, findInRecording } from "@sooth/client/find"
import type { Run } from "@sooth/client/runs"
import type { Take } from "@sooth/client/take-pages"
import { clock, day, duration, shortDuration } from "@sooth/client/time"
import type { OpenedRecording } from "@sooth/protocol"
import { useRef, useState } from "react"
import { Pressable, StyleSheet, View, type HostInstance } from "react-native"
import { colors, useWide } from "./look"
import { RunView, type Version } from "./run-again"
import { SaidText } from "./said-text"
import { ConfirmButton, IconButton, Labelled, Press, Words } from "./ui"

/** Beyond this the newest take is set smaller, and folded until someone wants all of it. */
const LONG = 500
/** More than fits in the lines of a closed take. */
const PREVIEW_LENGTH = 600

/** One that the phone wrote itself, one from the server, or both. */
export interface Item {
  id: string
  createdAt: number
  /** Null when the recovery key doesn't open it. */
  text: string | null
  take: Take | null
}

interface TakeProps {
  item: Item
  newest: boolean
  query: string
  open: boolean
  /** `top` is where on the screen the take begins. */
  toggle: (top: number) => void
  copied: boolean
  copy: (text: string) => void
  run: Run | undefined
  start: (take: OpenedRecording) => void
  stop: () => void
  keep: (take: OpenedRecording, run: Run & { state: "done" }) => Promise<void>
  drop: (id: string) => void
  remove: () => Promise<unknown>
}

export function TakeView(props: TakeProps) {
  const { item, newest, query, open, toggle, copied, copy, run, start, stop, keep, drop, remove } = props
  const { id, createdAt, text, take } = item
  const opened = take?.opened ?? null
  const wide = useWide()
  const place = useRef<HostInstance>(null)
  const [version, setVersion] = useState<Version>("new")
  // Someone waits for what they asked for, also when a newer take has taken the place of this one.
  const full = open || newest || !!run

  const long = (text?.length ?? 0) > LONG
  const done = run?.state === "done" ? run : null
  const folded = newest && long && !open && !done
  const shown = done && version === "new" ? done.result : opened
  const written = shown?.text ?? text

  const press = () => {
    if (!place.current) return toggle(0)
    place.current.measureInWindow((_left, top) => toggle(top))
  }
  const canToggle = newest ? long && !done : !run
  const when = <When at={createdAt} day={newest} durationMs={take?.durationMs} style={wide && styles.beside} />

  const body = () => {
    if (written === null) {
      return (
        <>
          <Words>This one can’t be opened with your key. It may be damaged.</Words>
          <View style={styles.tools}>
            <ConfirmButton icon="trash" label="Delete" question="Delete for good" action={remove} />
          </View>
        </>
      )
    }
    if (!full) {
      return (
        <Press
          style={styles.preview}
          onPress={press}
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
        >
          {!wide && when}
          <Preview text={written} take={opened} query={query} />
        </Press>
      )
    }
    return (
      <>
        {/* TalkBack has the button for it. Holding a finger on the text selects it, which is no press any more. */}
        <Pressable
          accessible={false}
          focusable={false}
          disabled={!canToggle}
          onPress={press}
          onLongPress={() => {}}
          delayLongPress={300}
        >
          {!wide && when}
          {shown && !folded && shown.raw !== shown.text && <SaidText raw={shown.raw} text={shown.text} />}
          <Words
            size={!newest || long ? "reading" : wide ? "latestWide" : "latest"}
            voice="written"
            selectable
            numberOfLines={folded ? 8 : undefined}
            style={styles.reading}
          >
            {written}
          </Words>
        </Pressable>
        {shown?.cleanup === "failed" && (
          <Words color="quiet" style={styles.untidied}>
            Tidying up didn’t work this time, so some of this is exactly as you said it.
          </Words>
        )}
        {run && opened && (
          <RunView
            run={run}
            version={version}
            choose={setVersion}
            stop={stop}
            use={() => keep(opened, done!)}
            drop={() => drop(id)}
          />
        )}
        <View style={styles.tools}>
          <IconButton
            icon={copied ? "tick" : "copy"}
            color={copied ? "voice" : "quiet"}
            label={copied ? "Copied" : newest ? "Copy" : `Copy the text from ${clock(createdAt)}`}
            onPress={() => copy(written)}
            accessibilityLiveRegion="polite"
          />
          {opened && !run && (
            <IconButton
              icon="again"
              label="Transcribe again"
              onPress={() => {
                setVersion("new")
                start(opened)
              }}
            />
          )}
          {take && !run && <ConfirmButton icon="trash" label="Delete" question="Delete for good" action={remove} />}
          {canToggle && (
            <IconButton
              icon={open ? "fold" : "unfold"}
              label={!newest ? "Close" : open ? "Show less" : "Show all"}
              onPress={press}
              accessibilityState={{ expanded: open }}
              style={styles.fold}
            />
          )}
        </View>
      </>
    )
  }
  return (
    <View ref={place} collapsable={false} style={newest ? styles.newest : styles.older}>
      <Labelled label={(wide || written === null) && when}>{body()}</Labelled>
    </View>
  )
}

/** The time, and small next to it how long someone talked. */
function When(props: { at: number; day: boolean; durationMs: number | undefined; style: false | { marginTop: number } }) {
  const { at, durationMs, style } = props
  const name = day(at)
  const time = props.day && name !== "Today" ? `${name} ${clock(at)}` : clock(at)
  return (
    <Words
      size="small"
      voice="firm"
      color="quiet"
      style={[styles.when, style]}
      accessibilityLabel={durationMs === undefined ? time : `${time}, ${duration(durationMs)}`}
    >
      {time}
      {durationMs !== undefined && `\u2003${shortDuration(durationMs)}`}
    </Words>
  )
}

/** The start of the take, or the part that was searched for in the voice it was found in. */
function Preview({ text, take, query }: { text: string; take: OpenedRecording | null; query: string }) {
  const found = query ? findInRecording(take ?? { text, raw: "" }, query) : null
  if (!found) {
    return (
      <Words size="take" numberOfLines={2}>
        {text.slice(0, PREVIEW_LENGTH)}
      </Words>
    )
  }
  const { before, match, after } = excerpt(found, query, PREVIEW_LENGTH)
  const voice = found.voice === "said" ? { voice: "said", color: "voice" } as const : {}
  return (
    <Words size="take" {...voice} numberOfLines={2}>
      {before}
      <Words size="take" {...voice} style={styles.match}>
        {match}
      </Words>
      {after}
    </Words>
  )
}

const styles = StyleSheet.create({
  newest: { marginBottom: 18 },
  older: { marginTop: 8 },
  when: { fontVariant: ["tabular-nums"], marginBottom: 6 },
  // In a column of its own the time stands on the line of the text's first words.
  beside: { marginTop: 4 },
  reading: { maxWidth: 580 },
  untidied: { marginTop: 12, maxWidth: 580 },
  // The first icon lines up with the text above it.
  tools: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginTop: 10, marginLeft: -12 },
  fold: { marginLeft: "auto", marginRight: -12 },
  preview: { minHeight: 48, paddingVertical: 10, maxWidth: 580 },
  match: { backgroundColor: colors.edge },
})
