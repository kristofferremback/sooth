import type { IconName } from "@sooth/client/icons"
import { useDeferredValue, useState } from "react"
import { StyleSheet, View } from "react-native"
import { ConnectionProvider } from "./account"
import { colors, HERE } from "./look"
import type { RecentText, SoothState } from "./NativeSooth"
import { NoticeProvider } from "./notice"
import { SettingsScreen } from "./settings"
import type { SignIn } from "./sign-in"
import { Takes } from "./takes"
import { AboveBar, IconButton, Input, useBack, useInsets } from "./ui"
import { Unlock } from "./unlock"
import { WordsScreen } from "./words"

const TABS = [
  { id: "takes", name: "History", icon: "history" },
  { id: "words", name: "Words", icon: "words" },
  { id: "settings", name: "Settings", icon: "settings" },
] as const satisfies { id: string; name: string; icon: IconName }[]
export type Tab = (typeof TABS)[number]["id"]

/** Signed out there is only what the phone itself has. */
export function Home({ state, recent, signIn }: { state: SoothState; recent: RecentText[]; signIn: SignIn }) {
  const { signedIn, unlocked } = state
  const [chosen, setTab] = useState<Tab>("takes")
  const [unlocking, setUnlocking] = useState(false)
  /** Null when nobody is searching. */
  const [typed, setTyped] = useState<string | null>(null)
  const search = useDeferredValue(typed)
  const tab = signedIn ? chosen : "takes"
  const searching = signedIn && typed !== null
  useBack(tab !== "takes", () => setTab("takes"))
  useBack(searching, () => setTyped(null))
  const choose = (next: Tab) => {
    setUnlocking(false)
    setTab(next)
  }
  const unlock = () => setUnlocking(true)
  const startSearching = () => {
    choose("takes")
    setTyped("")
  }

  return (
    <ConnectionProvider state={state}>
      <AboveBar
        bar={
          signedIn &&
          (searching ? <UnderSearch /> : <Dock tab={tab} choose={choose} search={unlocked ? startSearching : null} />)
        }
      >
        <NoticeProvider screen={tab}>
          {/* It stays, so that coming back to it finds it where it was. */}
          <View style={tab === "takes" && !unlocking ? styles.shown : styles.hidden}>
            <Takes
              state={state}
              recent={recent}
              signIn={signIn}
              search={signedIn && typed !== null ? search : null}
              visible={tab === "takes" && !unlocking}
              choose={choose}
              unlock={unlock}
            />
          </View>
          {unlocking && <Unlock close={() => setUnlocking(false)} />}
          {!unlocking && tab === "words" && <WordsScreen state={state} unlock={unlock} />}
          {!unlocking && tab === "settings" && <SettingsScreen state={state} signIn={signIn} unlock={unlock} />}
        </NoticeProvider>
        {searching && <SearchField change={setTyped} stop={() => setTyped(null)} />}
      </AboveBar>
    </ConnectionProvider>
  )
}

/** Under the thumb, and always in the same place. */
function Dock({ tab, choose, search }: { tab: Tab; choose: (tab: Tab) => void; search: (() => void) | null }) {
  const { right, bottom, left } = useInsets()
  return (
    <View style={[styles.dock, { paddingRight: right + 12, paddingBottom: bottom + 8, paddingLeft: left + 12 }]}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {TABS.map(({ id, name, icon }) => {
          const selected = id === tab
          return (
            <IconButton
              key={id}
              icon={icon}
              label={name}
              color={selected ? "onPrimary" : "quiet"}
              style={[styles.tab, selected && styles.here]}
              onPress={() => choose(id)}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
            />
          )
        })}
      </View>
      {search && <IconButton icon="search" label="Search what you’ve said" style={styles.search} onPress={search} />}
    </View>
  )
}

/** In the place of the dock, or right above the keyboard. */
function SearchField({ change, stop }: { change: (typed: string) => void; stop: () => void }) {
  const { right, left } = useInsets()
  return (
    <View style={[styles.dock, { paddingRight: right + 12, paddingBottom: 8, paddingLeft: left + 12 }]}>
      <View style={styles.field}>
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
    </View>
  )
}

const UnderSearch = () => <View style={{ height: useInsets().bottom }} />

const styles = StyleSheet.create({
  shown: { flex: 1 },
  hidden: { display: "none" },
  dock: { flexDirection: "row", justifyContent: "center", gap: 8, paddingTop: 8 },
  tabs: {
    flex: 1,
    maxWidth: 420,
    flexDirection: "row",
    padding: 4,
    borderRadius: 28,
    backgroundColor: colors.dock,
  },
  tab: { flex: 1 },
  here: { backgroundColor: HERE },
  search: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.dock },
  field: {
    flex: 1,
    maxWidth: 484,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 20,
    paddingRight: 4,
    borderRadius: 28,
    backgroundColor: colors.dock,
  },
  typed: { flex: 1, borderBottomWidth: 0 },
})
