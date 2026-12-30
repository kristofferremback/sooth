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
  type GestureResponderEvent,
  type HostInstance,
  type PressableProps,
  type ScrollViewProps,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type ViewStyle,
} from "react-native"
import type { IconName } from "@sooth/client/icons"
import { Icon } from "./icon"
import { colors, sizes, useColors, useWide, voices, type Color } from "./look"
import { Mark, Mouth, type Expression } from "./mark"
import { explain } from "./server"

export function Words({
  size = "ui",
  voice = "plain",
  color = "ink",
  style,
  ...props
}: TextProps & { size?: keyof typeof sizes; voice?: keyof typeof voices; color?: Color; ref?: Ref<HostInstance> }) {
  const colors = useColors()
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
      voice="written"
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
      onTouchStart={() => cancelAsked()}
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

export function BehindStatusBar({ color }: { color: string }) {
  return <View style={[styles.behindStatusBar, { backgroundColor: color, height: useInsets().top }]} />
}

/** It scrolls under the system's bars, but only the lower one is see-through. */
export function Screen({ children, contentContainerStyle, ...props }: ScrollViewProps) {
  const { top, right, bottom, left } = useInsets()
  const padding = { paddingTop: top + 14, paddingRight: right + 20, paddingBottom: bottom + 24, paddingLeft: left + 20 }
  return (
    <View style={styles.fill}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        {...props}
        contentContainerStyle={[styles.content, padding, contentContainerStyle]}
      >
        {children}
      </ScrollView>
      <BehindStatusBar color={colors.ground} />
    </View>
  )
}

/** For a sheet that isn't a long list. Its end is what someone sees first, right above the stone. */
export function LowScroll({ children }: { children: ReactNode }) {
  const { top } = useInsets()
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const atEnd = useRef(true)
  const stay = () => {
    if (atEnd.current) scroll.current?.scrollToEnd({ animated: false })
  }
  return (
    <ScrollView
      ref={scroll}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.lowContent, { paddingTop: top + 8 }]}
      onContentSizeChange={stay}
      onLayout={stay}
      scrollEventThrottle={16}
      onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
        atEnd.current = contentOffset.y + layoutMeasurement.height > contentSize.height - 8
      }}
    >
      {children}
    </ScrollView>
  )
}

/** The lower edge of the stone: something about what it holds, its mouth, and what can be done with it. */
export function StoneFoot(props: { expression?: Expression; children?: ReactNode; tools?: ReactNode }) {
  const { expression, children, tools } = props
  return (
    <View style={styles.foot}>
      <View style={styles.mouth} pointerEvents="none">
        <Mouth expression={expression} />
      </View>
      <View style={styles.about}>{children}</View>
      <View style={styles.tools}>{tools}</View>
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
        <View style={styles.columns}>
          <View style={styles.label}>
            <Mark size={96} expression={expression} />
          </View>
          <View style={styles.besideStone}>{children}</View>
        </View>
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

/** Fades under the finger, and has a ring when a keyboard or a switch gets to it. Android's own mark is too faint. */
export function Press({
  style,
  ...props
}: Omit<PressableProps, "style"> & { style?: StyleProp<ViewStyle>; ref?: Ref<HostInstance> }) {
  const [focused, setFocused] = useState(false)
  const colors = useColors()
  return (
    <Pressable
      {...props}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        style,
        (pressed || props.disabled) && styles.pressed,
        focused && [styles.focused, { outlineColor: colors.ink }],
      ]}
    />
  )
}

/** The one thing to do is `primary`. */
export function Button({
  children,
  primary = false,
  style,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  children: ReactNode
  primary?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const colors = useColors()
  return (
    <Press
      accessibilityRole="button"
      {...props}
      style={[styles.button, primary ? [styles.primary, { backgroundColor: colors.primary }] : styles.tool, style]}
    >
      <Words voice="firm" color={primary ? "onPrimary" : "ink"} style={primary && styles.centred}>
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

export function IconButton({
  icon,
  label,
  color,
  size,
  style,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  icon: IconName
  label: string
  color?: Color
  size?: number
  style?: StyleProp<ViewStyle>
}) {
  return (
    <Press accessibilityRole="button" accessibilityLabel={label} {...props} style={[styles.icon, style]}>
      <Icon name={icon} color={color} size={size} />
    </Press>
  )
}

/** Takes back what was asked last. */
let cancelAsked = () => {}

/** For something to press that acts on the second press. A double tap counts as one, and a tap elsewhere takes it back. */
export function useConfirm({ asks, action }: { asks: boolean; action: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  const [armed, arm, disarm] = useMoment(5_000)
  const armedAt = useRef(0)
  const onPress = () => {
    if (asks && !armed) {
      cancelAsked()
      cancelAsked = disarm
      armedAt.current = Date.now()
      return arm()
    }
    if (asks && Date.now() - armedAt.current < 400) return
    setBusy(true)
    disarm()
    void action().finally(() => setBusy(false))
  }
  const onTouchStart = (event: GestureResponderEvent) => armed && event.stopPropagation()
  return { busy, asking: asks && armed, button: { disabled: busy, onPress, onTouchStart } }
}

/** The second press is in the same place, on a wastebasket. */
export function ConfirmButton({
  icon,
  color,
  label,
  question,
  name,
  action,
}: {
  icon: IconName
  color?: Color
  label: string
  question: string
  /** What it is about, for who can't see where the button is. */
  name?: string
  action: () => Promise<unknown>
}) {
  const { busy, asking, button } = useConfirm({ asks: true, action })
  const asks = busy || asking
  const text = asks ? question : label
  return (
    <IconButton
      icon={asks ? "trash" : icon}
      color={asks ? "onDanger" : color}
      style={asks && styles.danger}
      {...button}
      label={name ? `${text}, ${name}` : text}
      accessibilityLiveRegion="polite"
    />
  )
}

/** One of a few, next to each other. */
export function Switch<T extends string>(props: {
  /** What it is about, when nothing on the screen says so. */
  label?: string
  options: readonly { id: T; name: string; description?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const colors = useColors()
  return (
    <View
      style={[styles.switch, { backgroundColor: colors.raised }]}
      accessibilityRole="radiogroup"
      accessibilityLabel={props.label}
    >
      {props.options.map(({ id, name, description }) => {
        const checked = id === props.value
        return (
          <Press
            key={id}
            style={[styles.option, checked && { backgroundColor: colors.primary }]}
            onPress={() => props.onChange(id)}
            accessibilityRole="radio"
            accessibilityState={{ checked }}
            accessibilityHint={description}
          >
            <Words voice="firm" color={checked ? "onPrimary" : "ink"}>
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
  const colors = useColors()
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
      style={[
        sizes.ui,
        voices.plain,
        styles.input,
        { color: colors.ink, borderColor: focused ? colors.voice : colors.edge },
        props.multiline && styles.inputBox,
        style,
      ]}
    />
  )
}

export function Field({ label, problem, ...props }: TextInputProps & { label: string; problem: string | null }) {
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  return (
    <View style={styles.field}>
      <Words size="small" voice="firm" color="quiet" onPress={() => input.current?.focus()}>
        {label}
      </Words>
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
  besideStone: { flex: 1, maxWidth: 520 },
  columns: { flexDirection: "row", gap: 24 },
  label: { width: 120 },
  lowContent: { flexGrow: 1, justifyContent: "flex-end", paddingBottom: 8 },
  foot: { flexDirection: "row", alignItems: "center", minHeight: 48 },
  mouth: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
  // It leaves the middle to the mouth.
  about: { width: "50%", paddingRight: 26 },
  tools: { flex: 1, flexDirection: "row", justifyContent: "flex-end", marginRight: -12 },
  button: { minHeight: 48, justifyContent: "center", borderRadius: 28 },
  primary: { paddingHorizontal: 24, paddingVertical: 8, alignSelf: "flex-start" },
  // The text lines up with what is above it, and the finger has room on both sides.
  tool: { minWidth: 48, paddingHorizontal: 12, paddingVertical: 8, marginHorizontal: -12, alignSelf: "flex-start" },
  danger: { backgroundColor: colors.danger },
  icon: { width: 48, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 24 },
  pressed: { opacity: 0.7 },
  focused: { outlineWidth: 2, outlineOffset: 2 },
  centred: { textAlign: "center" },
  switch: { flexDirection: "row", padding: 3, borderRadius: 24 },
  option: { flex: 1, minHeight: 42, alignItems: "center", justifyContent: "center", borderRadius: 21 },
  input: {
    minHeight: 48,
    paddingVertical: 10,
    paddingHorizontal: 0,
    borderBottomWidth: 1,
  },
  inputBox: { paddingHorizontal: 16, borderWidth: 1, borderRadius: 16 },
  field: { gap: 6 },
  problem: { marginTop: 12 },
  failure: { marginTop: 24, gap: 4 },
  loading: { marginTop: 24, minHeight: 48 },
})
