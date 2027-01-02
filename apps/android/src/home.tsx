import type { IconName } from "@sooth/client/icons"
import type { PromptDrafts } from "@sooth/client/prompts"
import { DOCK, seatOf } from "@sooth/client/one-stone"
import { useDeferredValue, useEffect, useState } from "react"
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Linking,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native"
import { ConnectionProvider, type Account } from "./account"
import { Icon } from "./icon"
import { colors, useWide } from "./look"
import type { RecentText, SoothState } from "./NativeSooth"
import { NoticePlace, NoticeProvider } from "./notice"
import { RAIL, Stage, StonePlace, useAway } from "./one-stone"
import { SettingsScreen } from "./settings"
import type { SignIn } from "./sign-in"
import { Takes } from "./takes"
import { BehindStatusBar, IconButton, Input, pebble, Press, useAnimated, useBack, useInsets } from "./ui"
import { Unlock } from "./unlock"
import { WordsScreen, type Draft } from "./words"

const TABS = [
  { id: "takes", name: "History", icon: "history" },
  { id: "words", name: "Words", icon: "words" },
  { id: "settings", name: "Settings", icon: "settings" },
] as const satisfies { id: string; name: string; icon: IconName }[]
export type Tab = (typeof TABS)[number]["id"]

const NO_PROMPTS: PromptDrafts = {}

/** Signed out there is only what the phone itself has. */
export function Home(props: {
  state: SoothState
  recent: RecentText[]
  reopened: Account | null
  signIn: SignIn
  firstTab: Tab
  addBubble: () => void
}) {
  const { state, recent, reopened, signIn, firstTab, addBubble } = props
  const { signedIn, unlocked } = state
  const wide = useWide()
  const { right, bottom, left } = useInsets()
  const [chosen, setTab] = useState<Tab>(firstTab)
  const [unlocking, setUnlocking] = useState(false)
  /** What the stone holds, of what is on the screen. */
  const [openId, setOpenId] = useState<string | null>(null)
  /** Null when nobody is searching. */
  const [typed, setTyped] = useState<string | null>(null)
  /** What someone wrote and hasn't saved. It is kept here, so that it is still there after they were elsewhere. */
  const [note, setNote] = useState<string | null>(null)
  const [prompts, setPrompts] = useState<PromptDrafts>(NO_PROMPTS)
  const [draft, setDraft] = useState<Draft | null>(null)
  if (!signedIn && (note !== null || prompts !== NO_PROMPTS || draft)) {
    setNote(null)
    setPrompts(NO_PROMPTS)
    setDraft(null)
  }
  const search = useDeferredValue(typed)
  const tab = signedIn ? chosen : "takes"
  const searching = signedIn && typed !== null
  useBack(tab !== "takes", () => choose("takes"))
  useBack(searching, () => setTyped(null))
  const choose = (next: Tab) => {
    setUnlocking(false)
    setOpenId(null)
    setTyped(null)
    setTab(next)
  }
  useEffect(() => {
    const comings = Linking.addEventListener("url", () => choose("settings"))
    return () => comings.remove()
  }, [])
  const unlock = () => {
    setOpenId(null)
    setUnlocking(true)
  }
  const startSearching = () => {
    choose("takes")
    setTyped("")
  }
  const open = { openId, setOpenId }
  const nav = { tab, choose, search: unlocked ? startSearching : null }

  return (
    <ConnectionProvider state={state} reopened={reopened}>
      <NoticeProvider screen={tab}>
        <Stage>
          <KeyboardAvoidingView behavior="padding" style={[styles.fill, { paddingLeft: left, paddingRight: right }]}>
            <View style={[styles.fill, wide && styles.beside]}>
              {wide && signedIn && <Rail {...nav} />}
              <View style={styles.fill}>
                {/* It stays, so that coming back to it finds it where it was. */}
                <View style={tab === "takes" && !unlocking ? styles.fill : styles.hidden}>
                  <Takes
                    state={state}
                    recent={recent}
                    signIn={signIn}
                    search={searching ? search : null}
                    visible={tab === "takes" && !unlocking}
                    choose={choose}
                    unlock={unlock}
                    {...open}
                  />
                </View>
                {unlocking && <Unlock close={() => setUnlocking(false)} />}
                {!unlocking && tab === "words" && <WordsScreen {...{ state, unlock, draft, setDraft }} {...open} />}
                {!unlocking && tab === "settings" && (
                  <SettingsScreen
                    {...{ state, signIn, unlock, addBubble, note, setNote, prompts, setPrompts }}
                    {...open}
                  />
                )}
                <NoticePlace />
              </View>
            </View>
            {searching && <SearchField wide={wide} change={setTyped} stop={() => setTyped(null)} />}
          </KeyboardAvoidingView>
          {searching && <View style={{ height: bottom }} />}
          {!wide && signedIn && !searching && <Dock {...nav} />}
          <BehindStatusBar />
        </Stage>
      </NoticeProvider>
    </ConnectionProvider>
  )
}

interface Nav {
  tab: Tab
  choose: (tab: Tab) => void
  search: (() => void) | null
}

/** Under the thumb, and always in the same place. The stone sits in it when it has nothing to hold. */
function Dock({ tab, choose, search }: Nav) {
  const { right, bottom, left } = useInsets()
  const width = useWindowDimensions().width - left - right
  // Without the button next to it the dock is as long as the screen allows.
  const end = search ? width - DOCK.after : width - DOCK.edge
  const seats = TABS.map((_, i) => seatOf(i, TABS.length, end + DOCK.after))
  return (
    <>
      <View style={[styles.shade, { height: DOCK.height + bottom }]} pointerEvents="none" />
      <StonePlace
        kind="dock"
        seat={seats[TABS.findIndex(({ id }) => id === tab)]}
        right={end}
        style={[styles.dock, { right, bottom, left }]}
      >
        <View accessibilityRole="tablist" style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {TABS.map(({ id, name, icon }, i) => (
            <DockTab
              key={id}
              icon={icon}
              name={name}
              selected={id === tab}
              style={{ left: seats[i]! - 32 }}
              press={() => choose(id)}
            />
          ))}
        </View>
        {search && <IconButton icon="search" label="Search what you’ve said" style={styles.search} onPress={search} />}
      </StonePlace>
    </>
  )
}

/** Its icon is on the stone while that sits under it, and in the hollow when it is away. */
function DockTab(props: {
  icon: IconName
  name: string
  selected: boolean
  style: StyleProp<ViewStyle>
  press: () => void
}) {
  const { icon, name, selected, style, press } = props
  const away = useAway()
  const height = !selected ? 0 : away ? -15 : -31
  const lift = useAnimated(height, LIFT)
  return (
    <Press
      style={[styles.tab, style]}
      onPress={press}
      accessibilityRole="tab"
      accessibilityLabel={name}
      accessibilityState={{ selected }}
    >
      <Animated.View style={{ transform: [{ translateY: lift }] }}>
        <Icon name={icon} color={selected && !away ? "ink" : "quiet"} />
      </Animated.View>
    </Press>
  )
}

const LIFT = { duration: 300, easing: Easing.bezier(0.3, 1.3, 0.5, 1), useNativeDriver: true }

/** What a wide screen has instead: it is high enough only for the list. */
function Rail({ tab, choose, search }: Nav) {
  const { top } = useInsets()
  return (
    <View style={[styles.rail, { paddingTop: top + 8 }]}>
      <View accessibilityRole="tablist" style={styles.rails}>
        {TABS.map(({ id, name, icon }) => {
          const selected = id === tab
          return (
            <IconButton
              key={id}
              icon={icon}
              label={name}
              color={selected ? "ink" : "quiet"}
              style={[styles.railTab, selected && styles.here]}
              onPress={() => choose(id)}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
            />
          )
        })}
      </View>
      {search && <IconButton icon="search" label="Search what you’ve said" style={styles.railTab} onPress={search} />}
    </View>
  )
}

/** In the dock, right above the keyboard. */
function SearchField(props: { wide: boolean; change: (typed: string) => void; stop: () => void }) {
  const { wide, change, stop } = props
  const { right, left } = useInsets()
  const width = useWindowDimensions().width - left - right
  const field = (
    <View style={wide ? styles.wideField : styles.field}>
      <Input
        style={styles.typed}
        accessibilityLabel="Search what you’ve said"
        placeholder="Search"
        autoFocus
        onChangeText={change}
        inputMode="search"
        autoCorrect={false}
        spellCheck={false}
      />
      <IconButton icon="close" label="Stop searching" onPress={stop} />
    </View>
  )
  if (wide) return field
  return (
    <StonePlace
      kind="dock"
      seat={seatOf(0, TABS.length, width)}
      right={width - DOCK.edge}
      style={[styles.dock, { position: "relative" }]}
    >
      {field}
    </StonePlace>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: "none" },
  beside: { flexDirection: "row" },
  shade: {
    position: "absolute",
    right: 0,
    bottom: 0,
    left: 0,
    experimental_backgroundImage: `linear-gradient(${colors.ground}00, ${colors.ground} 38%)`,
  },
  dock: { position: "absolute", height: DOCK.height },
  tab: { position: "absolute", bottom: 9, width: 64, height: 56, alignItems: "center", justifyContent: "center" },
  search: {
    position: "absolute",
    right: 12,
    bottom: DOCK.height - DOCK.bottom,
    width: 56,
    height: 54,
    backgroundColor: colors.raised,
    ...pebble(29, 24),
  },
  rail: { width: RAIL, alignItems: "center", gap: 4 },
  rails: { gap: 4 },
  railTab: { width: 56, height: 48 },
  here: { backgroundColor: colors.raised, ...pebble(25, 20) },
  field: {
    position: "absolute",
    top: 29,
    right: 16,
    bottom: 12,
    left: 124,
    flexDirection: "row",
    alignItems: "center",
  },
  wideField: { flexDirection: "row", alignItems: "center", marginLeft: RAIL, marginBottom: 8, paddingHorizontal: 6 },
  typed: { flex: 1, backgroundColor: "transparent", borderColor: "transparent", paddingHorizontal: 0 },
})
