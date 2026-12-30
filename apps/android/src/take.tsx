import { excerpt, findInRecording } from "@sooth/client/find"
import type { Run } from "@sooth/client/runs"
import type { Take } from "@sooth/client/take-pages"
import { clock, day, duration } from "@sooth/client/time"
import type { OpenedRecording } from "@sooth/protocol"
import { useRef, useState } from "react"
import { Image, StyleSheet, View, type HostInstance } from "react-native"
import { colors, useWide } from "./look"
import { RunView, type Version } from "./run-again"
import { SaidText } from "./said-text"
import { Button, ConfirmButton, Labelled, Press, Switch, Words } from "./ui"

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
  /** Copying is the one thing to do on the screen, unless signing in is. */
  primary: boolean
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
  const { item, newest, primary, query, open, toggle, copied, copy, run, start, stop, keep, drop, remove } = props
  const { id, createdAt, text, take } = item
  const opened = take?.opened ?? null
  const wide = useWide()
  const place = useRef<HostInstance>(null)
  const [voice, setVoice] = useState<"written" | "said">("written")
  const [version, setVersion] = useState<Version>("new")
  // Someone waits for what they asked for, also when a newer take has taken the place of this one.
  const full = open || newest || !!run

  const at = clock(createdAt)
  const long = (text?.length ?? 0) > LONG
  const size = !newest || long ? "reading" : wide ? "latestWide" : "latest"
  const done = run?.state === "done" ? run : null
  const said = opened && !done && voice === "said"
  // What Copy takes. A closed take has nothing to choose with.
  const shown = !full ? text ?? "" : done && version === "new" ? done.result.text : (said ? opened.raw : text) ?? ""
  const found = query && text !== null ? findInRecording(opened ?? { text, raw: "" }, query) : null

  const press = () => {
    if (!open && found) setVoice(found.voice)
    else if (!newest) setVoice("written")
    if (!place.current) return toggle(0)
    place.current.measureInWindow((_left, top) => toggle(top))
  }
  const copyButton = (
    <Button
      primary={primary}
      onPress={() => copy(shown)}
      accessibilityLabel={newest || copied ? undefined : `Copy the text from ${at}`}
      accessibilityLiveRegion="polite"
      style={primary ? styles.copy : wide && !newest ? styles.copyBeside : undefined}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  )
  const name = day(createdAt)
  const time = (
    <Words
      size="small"
      color="quiet"
      style={[styles.time, wide && (!newest ? styles.besideTake : long ? styles.besideReading : styles.besideLatest)]}
    >
      {newest && name !== "Today" ? `${name} at ${at}` : at}
      {full && take && `, ${duration(take.durationMs)}`}
    </Words>
  )
  const label =
    newest || wide || text === null ? (
      time
    ) : (
      <View style={styles.top}>
        {time}
        {copyButton}
      </View>
    )

  const body = () => {
    if (text === null) {
      return (
        <View style={styles.fill}>
          <Words>This take can’t be opened with your key. It may be damaged.</Words>
          <ConfirmButton label="Delete" question="Delete for good" action={remove} />
        </View>
      )
    }
    if (!full) {
      return (
        <Press
          style={[styles.fill, styles.preview]}
          onPress={press}
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
        >
          <Preview text={text} found={found} query={query} />
        </Press>
      )
    }
    const unfold = (newest ? long : !run) && (
      <Button onPress={press} accessibilityState={{ expanded: open }}>
        {!newest ? "Close" : open ? "Show less" : "Show all"}
      </Button>
    )
    return (
      <View style={styles.fill}>
        {said ? (
          <SaidText raw={opened.raw} text={opened.text} size={size} />
        ) : (
          <Words
            size={size}
            voice="written"
            selectable
            numberOfLines={newest && long && !open && !done ? 8 : undefined}
            style={styles.reading}
          >
            {shown}
          </Words>
        )}
        {(done && version === "new" ? done.result.cleanup : opened?.cleanup) === "failed" && (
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
          {newest && copyButton}
          {opened && !done && opened.raw !== opened.text && (
            <Switch options={VOICES} value={voice} onChange={setVoice} />
          )}
        </View>
        <View style={styles.tools}>
          {opened && !run && (
            <Button
              icon={<Image source={AGAIN} tintColor={colors.ink} style={styles.icon} />}
              onPress={() => {
                setVersion("new")
                start(opened)
              }}
            >
              Transcribe again
            </Button>
          )}
          {take && !run && <ConfirmButton label="Delete" question="Delete for good" action={remove} />}
          {unfold}
        </View>
      </View>
    )
  }
  return (
    <View ref={place} collapsable={false}>
      <Labelled label={label}>
        <View style={[styles.beside, !wide && !newest && text !== null && styles.underTop]}>
          {body()}
          {wide && !newest && text !== null && copyButton}
        </View>
      </Labelled>
    </View>
  )
}

const VOICES = [
  { id: "written", name: "Written" },
  { id: "said", name: "Said" },
] as const
/** In res/drawable. */
const AGAIN = { uri: "ic_again" }

/** The start of the take, or the part that was searched for in the voice it was found in. */
function Preview({ text, found, query }: { text: string; found: ReturnType<typeof findInRecording>; query: string }) {
  const part = found && excerpt(found, query, PREVIEW_LENGTH)
  return (
    <Words size="take" voice={found?.voice === "said" ? "said" : "plain"} numberOfLines={3}>
      {part ? (
        <>
          {part.before}
          <Words size="take" voice="strong" style={styles.match}>
            {part.match}
          </Words>
          {part.after}
        </>
      ) : (
        text.slice(0, PREVIEW_LENGTH)
      )}
    </Words>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  time: { fontVariant: ["tabular-nums"] },
  // In a column of its own the time stands on the line of the text's first words, and so does the button.
  besideLatest: { marginTop: 16 },
  besideReading: { marginTop: 7 },
  besideTake: { marginTop: 3 },
  copyBeside: { marginTop: -11 },
  reading: { maxWidth: 580 },
  untidied: { marginTop: 12, maxWidth: 580 },
  icon: { width: 20, height: 20 },
  tools: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 28, rowGap: 8, marginTop: 8 },
  copy: { minWidth: 104 },
  top: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 20,
    minHeight: 48,
  },
  beside: { flexDirection: "row", gap: 24, alignItems: "flex-start" },
  // The row above is as high as its button needs, which is more than the time in it does.
  underTop: { marginTop: -8 },
  preview: { minHeight: 48, paddingBottom: 16 },
  match: { backgroundColor: colors.edge },
})
