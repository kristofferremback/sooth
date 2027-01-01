import {
  createContext,
  use,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type Ref,
} from "react"
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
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
import { isRightToLeft } from "@sooth/protocol/writing"
import { Icon, type AndroidIcon } from "./icon"
import { colors, sizes, useColors, useWide, voices, type Color } from "./look"
import { Mark, type Expression } from "./mark"
import { SetUnderContext, Spot } from "./one-stone"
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

/** The corners of what can be pressed: worn like the stone, and rounder above. */
export const pebble = (above: number, under: number): ViewStyle => ({
  borderTopLeftRadius: above,
  borderTopRightRadius: above + 2,
  borderBottomRightRadius: under + 1,
  borderBottomLeftRadius: under,
})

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

export function BehindStatusBar() {
  return <View style={[styles.behindStatusBar, { height: useInsets().top }]} />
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
      <BehindStatusBar />
    </View>
  )
}

const MOUTH = 54
const OVER_FOOT = 14
const ABOVE_FOOT = 18

/**
 * The lower edge of the stone: something about what it holds, its mouth, and what can be done with it. The mouth is in
 * the middle where there is room for it there, and above the rest where there isn't.
 */
export function StoneFoot(props: {
  close?: () => void
  /** What that does, when it is more than closing. */
  closes?: string
  children?: ReactNode
  tools?: ReactNode
}) {
  const { close, closes = "Close", children, tools } = props
  const setUnder = use(SetUnderContext)
  const [row, mouth] = [useRef<HostInstance>(null), useRef<HostInstance>(null)]
  const sides = [useRef<HostInstance>(null), useRef<HostInstance>(null)]
  const [isAbove, setAbove] = useState(false)
  // Neither side is wider or narrower for where the mouth is, so this can't go back and forth.
  const fit = () => {
    const room = mouth.current!.getBoundingClientRect()
    const [from, to] = [(room.left + room.right - MOUTH) / 2, (room.left + room.right + MOUTH) / 2]
    const boxes = sides.map((side) => side.current!.getBoundingClientRect())
    setAbove(boxes.some(({ left, right }) => left < to && right > from))
    setUnder(row.current!.getBoundingClientRect().height + OVER_FOOT)
  }
  useLayoutEffect(fit)
  return (
    <View ref={row} style={[styles.foot, isAbove && styles.underMouth]} onLayout={fit}>
      <View ref={mouth} style={[styles.mouth, isAbove && styles.mouthAbove]} pointerEvents="box-none">
        {close ? (
          <Press style={styles.close} onPress={close} accessibilityRole="button" accessibilityLabel={closes}>
            <Spot width={MOUTH} />
          </Press>
        ) : (
          <Spot width={MOUTH} />
        )}
      </View>
      <View ref={sides[0]} style={styles.about} onLayout={fit}>
        {children}
      </View>
      <View ref={sides[1]} style={styles.tools} onLayout={fit}>
        {tools}
      </View>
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
/** For a row in a list with the stone. It still counts as pressed when the stone moves it from under the finger. */
export const MAY_MOVE = { top: 2_000, bottom: 2_000 }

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
      style={[styles.button, { backgroundColor: primary ? colors.primary : colors.raised }, style]}
    >
      <Words voice="firm" color={primary ? "onPrimary" : "ink"} style={styles.centred}>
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
  icon: AndroidIcon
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
  disabled,
}: {
  icon: AndroidIcon
  color?: Color
  label: string
  question: string
  /** What it is about, for who can't see where the button is. */
  name?: string
  action: () => Promise<unknown>
  disabled?: boolean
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
      disabled={disabled || busy}
      label={name ? `${text}, ${name}` : text}
      accessibilityLiveRegion="polite"
    />
  )
}

/** One of a few, next to each other on the stone. Its mouth goes to the one that is chosen. */
export function Switch<T extends string>(props: {
  label: string
  options: readonly { id: T; name: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const colors = useColors()
  return (
    <View style={styles.switch} accessibilityRole="radiogroup" accessibilityLabel={props.label}>
      {props.options.map(({ id, name }) => {
        const checked = id === props.value
        return (
          <Press
            key={id}
            style={[styles.option, checked && { backgroundColor: colors.hollow }]}
            onPress={() => props.onChange(id)}
            accessibilityRole="radio"
            accessibilityState={{ checked }}
          >
            <Words voice="firm" color={checked ? "ink" : "quiet"}>
              {name}
            </Words>
            <View style={styles.sign}>{checked && <Spot width={24} />}</View>
          </Press>
        )
      })}
    </View>
  )
}

/** React Native keeps every text at the left. */
export const alignment = (text: string) => isRightToLeft(text) && ({ textAlign: "right" } as const)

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
        { color: colors.ink, backgroundColor: colors.hollow, borderColor: focused ? colors.voice : colors.hollow },
        style,
      ]}
    />
  )
}

export function Field(
  props: TextInputProps & {
    label: string
    problem: string | null
    /** For a text too long to see at once, which Android would show the end of. */
    fromStart?: boolean
  },
) {
  const { label, problem, fromStart, ...others } = props
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const isPlaced = useRef(false)
  const place = () => {
    if (fromStart && !isPlaced.current) input.current?.setSelection(0, 0)
    isPlaced.current = true
  }
  return (
    <View style={styles.field}>
      <Words size="small" voice="firm" color="quiet" style={styles.fieldName} onPress={() => input.current?.focus()}>
        {label}
      </Words>
      <Input ref={input} accessibilityLabel={label} onLayout={place} {...others} />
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

/** Asks for it at once. */
export function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<unknown>(null)
  const reload = async () => {
    setError(null)
    try {
      setData(await load())
    } catch (error) {
      setError(error)
    }
  }
  useEffect(() => void reload(), [])
  return { data, error, reload }
}

/** Goes to `toValue` whenever that changes. */
export function useAnimated(toValue: number, timing: Omit<Animated.TimingAnimationConfig, "toValue">): Animated.Value {
  const value = useRef(new Animated.Value(toValue)).current
  useEffect(() => {
    // React Native animates also when the system's "remove animations" is on.
    void AccessibilityInfo.isReduceMotionEnabled().then((still) =>
      still ? value.setValue(toValue) : Animated.timing(value, { ...timing, toValue }).start(),
    )
  }, [toValue])
  return value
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
  behindStatusBar: { position: "absolute", top: 0, left: 0, right: 0, backgroundColor: colors.ground },
  title: { marginBottom: 12, maxWidth: 560 },
  room: { flexGrow: 1 },
  stone: { position: "absolute", bottom: UNDER_STONE, left: 0 },
  wideStep: { justifyContent: "center" },
  besideStone: { flex: 1, maxWidth: 520 },
  columns: { flexDirection: "row", gap: 24 },
  label: { width: 120 },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    marginTop: OVER_FOOT,
    marginLeft: -14,
  },
  underMouth: { paddingTop: ABOVE_FOOT },
  mouth: { ...StyleSheet.absoluteFill, left: 14, alignItems: "center", justifyContent: "center" },
  mouthAbove: { bottom: undefined, height: ABOVE_FOOT },
  close: { height: 48, paddingHorizontal: 12, justifyContent: "center", ...pebble(28, 20) },
  about: { flexShrink: 1, paddingLeft: 22, paddingRight: 8 },
  tools: { flexDirection: "row", alignItems: "center" },
  button: {
    minHeight: 46,
    justifyContent: "center",
    alignSelf: "flex-start",
    paddingHorizontal: 22,
    paddingVertical: 8,
    ...pebble(26, 20),
  },
  danger: { backgroundColor: colors.danger },
  icon: { width: 44, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 24 },
  pressed: { opacity: 0.7 },
  focused: { outlineWidth: 2, outlineOffset: 2 },
  centred: { textAlign: "center" },
  switch: { flexDirection: "row", marginHorizontal: -14 },
  option: { flex: 1, minHeight: 62, alignItems: "center", justifyContent: "center", gap: 6, ...pebble(26, 20) },
  sign: { height: 8 },
  input: { minHeight: 48, paddingVertical: 11, paddingHorizontal: 18, borderWidth: 1, ...pebble(23, 17) },
  field: { gap: 6 },
  fieldName: { paddingLeft: 18 },
  problem: { marginTop: 12 },
  failure: { marginTop: 24, gap: 4 },
})
