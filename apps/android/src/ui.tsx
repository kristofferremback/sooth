import { useEffect, useRef, useState, type ReactNode, type Ref } from "react"
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type HostInstance,
  type PressableProps,
  type ScrollViewProps,
  type StyleProp,
  type TextProps,
  type ViewStyle,
} from "react-native"
import { colors, sizes, useWide, voices, type Color } from "./look"
import { Mark, type Expression } from "./mark"

export function Words({
  size = "ui",
  voice = "plain",
  color = "ink",
  style,
  ...props
}: TextProps & { size?: keyof typeof sizes; voice?: keyof typeof voices; color?: Color; ref?: Ref<HostInstance> }) {
  return <Text {...props} style={[sizes[size], voices[voice], { color: colors[color] }, style]} />
}

const UNDER_STONE = 28

let firstScreen = true

/** The heading of a screen. TalkBack goes to it whenever the screen changes, except when the app has just opened. */
export function Title({ children, size = "title" }: { children: ReactNode; size?: "title" | "welcome" }) {
  const heading = useRef<HostInstance>(null)
  useEffect(() => {
    if (!firstScreen && heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current, "focus")
    firstScreen = false
  }, [])
  return (
    <Words
      ref={heading}
      size={size}
      voice="heading"
      accessibilityRole="header"
      textBreakStrategy="balanced"
      style={styles.title}
    >
      {children}
    </Words>
  )
}

/** Everything scrolls under the system's bars, but only the lower one is see-through. */
export function Screen({ children, contentContainerStyle, ...props }: ScrollViewProps) {
  const [insets, setInsets] = useState({ top: StatusBar.currentHeight ?? 0, right: 0, bottom: 0, left: 0 })
  return (
    <View
      style={[styles.screen, { backgroundColor: colors.ground }]}
      experimental_onSafeAreaInsetsChange={({ nativeEvent }) => setInsets(nativeEvent.insets)}
    >
      <StatusBar barStyle="light-content" />
      <ScrollView
        {...props}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + 14,
            paddingRight: insets.right + 20,
            paddingBottom: insets.bottom + 32,
            paddingLeft: insets.left + 20,
          },
          contentContainerStyle,
        ]}
      >
        {children}
      </ScrollView>
      <View style={[styles.behindStatusBar, { height: insets.top, backgroundColor: colors.ground }]} />
    </View>
  )
}

/**
 * One thing to read and to do, next to the stone. It is low on the screen, where the thumb is. The stone above it has
 * only what room is left: a button that has to be scrolled to is easily missed.
 */
export function Step({ expression, children }: { expression?: Expression; children: ReactNode }) {
  const wide = useWide()
  const { height, fontScale } = useWindowDimensions()
  // On a small screen, or with large text, the words need the room.
  const size = height / fontScale < 700 ? 72 : 112
  const [room, setRoom] = useState(0)
  if (wide) {
    return (
      <Screen contentContainerStyle={styles.wideStep}>
        <Labelled label={<Mark size={96} expression={expression} />}>
          <View style={styles.besideStone}>{children}</View>
        </Labelled>
      </Screen>
    )
  }
  return (
    <Screen>
      <View style={styles.room} onLayout={({ nativeEvent }) => setRoom(nativeEvent.layout.height)}>
        {room >= size + UNDER_STONE && (
          <View style={styles.stone}>
            <Mark size={size} expression={expression} />
          </View>
        )}
      </View>
      {children}
    </Screen>
  )
}

/** On a wide screen what is in `label` has a column of its own, and otherwise it goes above the rest. */
export function Labelled({ label, children }: { label?: ReactNode; children: ReactNode }) {
  if (!useWide()) {
    return (
      <View>
        {label}
        {children}
      </View>
    )
  }
  return (
    <View style={styles.columns}>
      <View style={styles.label}>{label}</View>
      <View style={styles.body}>{children}</View>
    </View>
  )
}

/** Fades under the finger, and has a ring when a keyboard or a switch gets to it. Android's own mark is too faint. */
export function Press({ style, ...props }: Omit<PressableProps, "style"> & { style?: StyleProp<ViewStyle> }) {
  const [focused, setFocused] = useState(false)
  return (
    <Pressable
      {...props}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [style, (pressed || props.disabled) && styles.pressed, focused && styles.focused]}
    />
  )
}

/** The one thing to do is `primary`. */
export function Button({
  children,
  primary = false,
  danger = false,
  style,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  children: ReactNode
  primary?: boolean
  danger?: boolean
  style?: StyleProp<ViewStyle>
}) {
  return (
    <Press
      accessibilityRole="button"
      {...props}
      style={[styles.button, primary ? styles.primary : styles.tool, style]}
    >
      <Words voice="strong" color={primary ? "onStone" : danger ? "danger" : "ink"} style={primary && styles.centred}>
        {children}
      </Words>
    </Press>
  )
}

/** Says for a while that it was done, in its own place. */
export function useMoment(ms: number): [active: boolean, start: () => void, stop: () => void] {
  const [startedAt, setStartedAt] = useState<number | null>(null)
  useEffect(() => {
    if (startedAt === null) return
    const timer = setTimeout(() => setStartedAt(null), ms)
    return () => clearTimeout(timer)
  }, [startedAt])
  return [startedAt !== null, () => setStartedAt(Date.now()), () => setStartedAt(null)]
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1 },
  behindStatusBar: { position: "absolute", top: 0, left: 0, right: 0 },
  title: { marginBottom: 12, maxWidth: 560 },
  room: { flexGrow: 1 },
  stone: { position: "absolute", bottom: UNDER_STONE, left: 0 },
  wideStep: { justifyContent: "center" },
  besideStone: { maxWidth: 520 },
  columns: { flexDirection: "row", gap: 24 },
  label: { width: 120 },
  body: { flex: 1 },
  button: { minHeight: 48, justifyContent: "center", borderRadius: 28 },
  primary: { backgroundColor: colors.stone, paddingHorizontal: 24, paddingVertical: 8, alignSelf: "flex-start" },
  // The text lines up with what is above it, and the finger has room on both sides.
  tool: { minWidth: 48, paddingHorizontal: 12, paddingVertical: 8, marginHorizontal: -12, alignSelf: "flex-start" },
  pressed: { opacity: 0.7 },
  focused: { outlineColor: colors.ink, outlineWidth: 2, outlineOffset: 2 },
  centred: { textAlign: "center" },
})
