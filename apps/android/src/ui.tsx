import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type Ref,
} from "react"
import {
  AccessibilityInfo,
  BackHandler,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type HostInstance,
  type PressableProps,
  type ScrollViewProps,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type ViewStyle,
} from "react-native"
import { colors, sizes, useWide, voices, type Color } from "./look"
import { Mark, type Expression } from "./mark"
import { explain } from "./server"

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

const NO_INSETS = { top: StatusBar.currentHeight ?? 0, right: 0, bottom: 0, left: 0 }
const InsetsContext = createContext(NO_INSETS)

/** Measures the system's bars and cutouts for every screen in it. */
export function InsetsProvider({ children }: { children: ReactNode }) {
  const [insets, setInsets] = useState(NO_INSETS)
  return (
    <View
      style={[styles.fill, styles.ground]}
      experimental_onSafeAreaInsetsChange={({ nativeEvent }) => setInsets(nativeEvent.insets)}
    >
      <StatusBar barStyle="light-content" />
      <InsetsContext value={insets}>{children}</InsetsContext>
    </View>
  )
}

export const useInsets = () => useContext(InsetsContext)

/** Screens above `bar`, if there is one, which has the system's lower bar for itself. The keyboard comes over it. */
export function AboveBar({ bar, children }: { bar: ReactNode; children: ReactNode }) {
  const insets = useInsets()
  return (
    <>
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
        <InsetsContext value={bar ? { ...insets, bottom: 0 } : insets}>{children}</InsetsContext>
      </KeyboardAvoidingView>
      {bar}
    </>
  )
}

/** For whatever scrolls. It does so under the system's bars, but only the lower one is see-through. */
export function useScreenPadding() {
  const { top, right, bottom, left } = useInsets()
  return { paddingTop: top + 14, paddingRight: right + 20, paddingBottom: bottom + 32, paddingLeft: left + 20 }
}

export function BehindStatusBar() {
  return <View style={[styles.behindStatusBar, styles.ground, { height: useInsets().top }]} />
}

export function Screen({ children, contentContainerStyle, ...props }: ScrollViewProps) {
  return (
    <View style={styles.fill}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        {...props}
        contentContainerStyle={[styles.content, useScreenPadding(), contentContainerStyle]}
      >
        {children}
      </ScrollView>
      <BehindStatusBar />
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
  icon,
  style,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  children: ReactNode
  primary?: boolean
  danger?: boolean
  icon?: ReactNode
  style?: StyleProp<ViewStyle>
}) {
  return (
    <Press
      accessibilityRole="button"
      {...props}
      style={[styles.button, primary ? styles.primary : styles.tool, icon ? styles.withIcon : undefined, style]}
    >
      {icon}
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

/** Acts on the second press. A double tap counts as one. */
export function ConfirmButton({
  label,
  question,
  busyLabel = question,
  name,
  action,
}: {
  label: string
  /** What the button says until it is pressed again. Null when there is nothing to lose. */
  question: string | null
  busyLabel?: string | null
  /** What it is about, for who can't see where the button is. */
  name?: string
  action: () => Promise<unknown>
}) {
  const [busy, setBusy] = useState(false)
  const [armed, arm, disarm] = useMoment(5_000)
  const armedAt = useRef(0)
  const asks = armed && question !== null
  const press = () => {
    if (question && !armed) {
      armedAt.current = Date.now()
      return arm()
    }
    if (question && Date.now() - armedAt.current < 400) return
    setBusy(true)
    disarm()
    void action().finally(() => setBusy(false))
  }
  const text = (busy && busyLabel) || (asks ? question : label)
  return (
    <Button
      danger={asks}
      disabled={busy}
      onPress={press}
      accessibilityLabel={name && `${text}, ${name}`}
      accessibilityLiveRegion="polite"
    >
      {text}
    </Button>
  )
}

/** One of two, next to each other. */
export function Switch<T extends string>(props: {
  options: readonly { id: T; name: string }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <View style={styles.switch}>
      {props.options.map(({ id, name }) => {
        const selected = id === props.value
        return (
          <Press
            key={id}
            style={[styles.option, selected && styles.selected]}
            onPress={() => props.onChange(id)}
            accessibilityRole="button"
            accessibilityState={{ selected }}
          >
            <Words voice="strong" color={selected ? "ink" : "quiet"}>
              {name}
            </Words>
          </Press>
        )
      })}
    </View>
  )
}

export function Input({ style, ...props }: TextInputProps & { ref?: Ref<ComponentRef<typeof TextInput>> }) {
  const [focused, setFocused] = useState(false)
  return (
    <TextInput
      placeholderTextColor={colors.quiet}
      selectionColor={colors.quiet}
      cursorColor={colors.ink}
      autoComplete="off"
      importantForAutofill="no"
      // Otherwise the keyboard hides the app when the phone lies on its side.
      disableFullscreenUI
      {...props}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={[sizes.ui, voices.plain, styles.input, focused && styles.inputFocused, style]}
    />
  )
}

export function Field({ label, problem, ...props }: TextInputProps & { label: string; problem: string | null }) {
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  return (
    <View style={styles.field}>
      <Words onPress={() => input.current?.focus()}>{label}</Words>
      <Input ref={input} accessibilityLabel={label} {...props} />
      <Problem>{problem}</Problem>
    </View>
  )
}

export function Problem({ children }: { children: string | null }) {
  if (!children) return null
  return (
    <Words color="danger" accessibilityLiveRegion="polite" style={styles.problem}>
      {children}
    </Words>
  )
}

export function Failure({ error, retry }: { error: unknown; retry: () => unknown }) {
  return (
    <View style={styles.failure}>
      <Words accessibilityLiveRegion="polite">{explain(error)}</Words>
      <Button onPress={() => void retry()}>Try again</Button>
    </View>
  )
}

export function Loading() {
  return (
    <View style={styles.loading} accessible accessibilityLabel="Loading">
      <Mark size={36} expression="chewing" />
    </View>
  )
}

export function Heading({ children }: { children: string }) {
  return (
    <Words size="heading" voice="heading" accessibilityRole="header" style={styles.heading}>
      {children}
    </Words>
  )
}

/** Runs instead of leaving the app, while `active`. */
export function useBack(active: boolean, back: () => void) {
  useEffect(() => {
    if (!active) return
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      back()
      return true
    })
    return () => subscription.remove()
  }, [active])
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  ground: { backgroundColor: colors.ground },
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
  withIcon: { flexDirection: "row", alignItems: "center", gap: 10 },
  pressed: { opacity: 0.7 },
  focused: { outlineColor: colors.ink, outlineWidth: 2, outlineOffset: 2 },
  centred: { textAlign: "center" },
  switch: { flexDirection: "row", marginHorizontal: -12 },
  option: { minHeight: 48, minWidth: 48, justifyContent: "center", paddingHorizontal: 14, borderRadius: 28 },
  selected: { backgroundColor: colors.edge },
  input: {
    minHeight: 48,
    paddingVertical: 11,
    paddingHorizontal: 18,
    borderWidth: 1,
    borderColor: colors.quiet,
    borderRadius: 24,
    backgroundColor: colors.lifted,
    color: colors.ink,
  },
  inputFocused: { borderColor: colors.ink },
  field: { gap: 6 },
  problem: { marginTop: 12 },
  failure: { marginTop: 24, gap: 4 },
  loading: { marginTop: 24, minHeight: 48 },
  heading: { marginTop: 44, marginBottom: 4 },
})
