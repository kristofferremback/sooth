import { duration } from "@sooth/client/time"
import { useRef, useState, useSyncExternalStore } from "react"
import { StyleSheet, View, type GestureResponderEvent, type HostInstance } from "react-native"
import { colors } from "./look"
import NativeSooth, { type Playback } from "./NativeSooth"
import { useNotice } from "./notice"
import { explain, isStopped } from "./server"
import { Press, Words } from "./ui"

const SEEKABLE_MS = 30_000
const STEP_MS = 10_000

let latest: Playback | null = null
const listeners = new Set<() => void>()
NativeSooth.onPlayback((playback) => {
  latest = playback
  for (const listener of listeners) listener()
})
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Which one was to play last. It may still be on its way to the phone. */
let wanted: string | null = null
export function stopPlaying(id: string): void {
  if (wanted === id) NativeSooth.pause()
}

const minutes = (ms: number) =>
  `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`

/** One line: the button, and for what is long enough where it is. */
export function TakePlayer({ id, durationMs }: { id: string; durationMs: number }) {
  const say = useNotice()
  const playback = useSyncExternalStore(subscribe, () => (latest?.id === id ? latest : null))
  const [opening, setOpening] = useState(false)
  const playing = playback?.playing ?? false
  const press = async () => {
    if (playing) return NativeSooth.pause()
    setOpening(true)
    wanted = id
    try {
      await NativeSooth.play(id)
    } catch (error) {
      if (!isStopped(error)) say({ text: explain(error), failed: true })
    } finally {
      setOpening(false)
    }
  }
  return (
    <View style={styles.player}>
      <Press style={styles.play} disabled={opening} onPress={press} accessibilityRole="button">
        {playing ? (
          <View style={styles.pause}>
            <View style={styles.bar} />
            <View style={styles.bar} />
          </View>
        ) : (
          <View style={styles.triangle} />
        )}
        <Words voice="strong" style={styles.name}>
          {playing ? "Pause" : "Play"}
        </Words>
      </Press>
      {durationMs >= SEEKABLE_MS && (
        <Track positionMs={playback?.positionMs ?? 0} durationMs={durationMs} enabled={!!playback} />
      )}
      <Words size="small" color="quiet" style={styles.time} accessibilityLabel={duration(durationMs)}>
        {playback?.positionMs ? `${minutes(playback.positionMs)} / ${minutes(durationMs)}` : minutes(durationMs)}
      </Words>
    </View>
  )
}

function Track({ positionMs, durationMs, enabled }: { positionMs: number; durationMs: number; enabled: boolean }) {
  const track = useRef<HostInstance>(null)
  const place = useRef({ left: 0, width: 1 })
  const [dragged, setDragged] = useState<number | null>(null)
  const shown = dragged ?? positionMs
  const seek = (ms: number) => NativeSooth.seek(Math.max(0, Math.min(durationMs, ms)))
  const at = ({ nativeEvent }: GestureResponderEvent) => {
    const { left, width } = place.current
    return Math.max(0, Math.min(1, (nativeEvent.pageX - left) / width)) * durationMs
  }
  const part = `${Math.min(100, (shown / durationMs) * 100)}%` as const
  return (
    <View
      ref={track}
      style={[styles.touch, !enabled && styles.disabled]}
      onLayout={() => track.current?.measureInWindow((left, _top, width) => (place.current = { left, width }))}
      onStartShouldSetResponder={() => enabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        setDragged(at(event))
        // Or the list takes over once the finger strays up or down.
        return true
      }}
      onResponderMove={(event) => setDragged(at(event))}
      onResponderRelease={(event) => {
        seek(at(event))
        setDragged(null)
      }}
      onResponderTerminate={() => setDragged(null)}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Position in the recording"
      accessibilityState={{ disabled: !enabled }}
      accessibilityValue={{ text: `${duration(shown)} of ${duration(durationMs)}` }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) =>
        enabled && seek(positionMs + (nativeEvent.actionName === "increment" ? STEP_MS : -STEP_MS))
      }
    >
      <View style={styles.line}>
        <View style={[styles.passed, { width: part }]} />
      </View>
      <View style={[styles.knob, { left: part }]} />
    </View>
  )
}

const KNOB = 16

const styles = StyleSheet.create({
  player: { flexDirection: "row", alignItems: "center", gap: 20, minHeight: 48 },
  play: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    borderRadius: 28,
    paddingHorizontal: 12,
    marginLeft: -12,
  },
  triangle: {
    borderTopWidth: 8,
    borderBottomWidth: 8,
    borderLeftWidth: 13,
    borderTopColor: "transparent",
    borderBottomColor: "transparent",
    borderLeftColor: colors.ink,
  },
  pause: { flexDirection: "row", gap: 5, width: 13 },
  bar: { width: 4, height: 16, borderRadius: 1, backgroundColor: colors.ink },
  // As wide for both words, so that the line next to it stays where it is.
  name: { marginLeft: 12, minWidth: 48 },
  time: { fontVariant: ["tabular-nums"] },
  touch: { flex: 1, height: 48, justifyContent: "center" },
  disabled: { opacity: 0.5 },
  line: { height: 4, borderRadius: 2, backgroundColor: colors.edge },
  passed: { height: 4, borderRadius: 2, backgroundColor: colors.ink },
  knob: {
    position: "absolute",
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    marginLeft: -KNOB / 2,
    backgroundColor: colors.ink,
  },
})
