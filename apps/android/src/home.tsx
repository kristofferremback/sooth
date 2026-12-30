import type { IconName } from "@sooth/client/icons"
import { useState } from "react"
import { Image, StyleSheet, View } from "react-native"
import { ConnectionProvider } from "./account"
import { Icon } from "./icon"
import { colors } from "./look"
import type { RecentText, SoothState } from "./NativeSooth"
import { NoticeProvider } from "./notice"
import { SettingsScreen } from "./settings"
import type { SignIn } from "./sign-in"
import { Takes } from "./takes"
import { AboveBar, Press, useBack, useInsets } from "./ui"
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
  const { signedIn } = state
  const [chosen, setTab] = useState<Tab>("takes")
  const [unlocking, setUnlocking] = useState(false)
  const tab = signedIn ? chosen : "takes"
  useBack(tab !== "takes", () => setTab("takes"))
  const choose = (next: Tab) => {
    setUnlocking(false)
    setTab(next)
  }
  const unlock = () => setUnlocking(true)

  return (
    <ConnectionProvider state={state}>
      <AboveBar bar={signedIn && <TabBar tab={tab} choose={choose} />}>
        <NoticeProvider screen={tab}>
          {/* It stays, so that coming back to it finds it where it was. */}
          <View style={tab === "takes" && !unlocking ? styles.shown : styles.hidden}>
            <Takes
              state={state}
              recent={recent}
              signIn={signIn}
              visible={tab === "takes" && !unlocking}
              choose={choose}
              unlock={unlock}
            />
          </View>
          {unlocking && <Unlock close={() => setUnlocking(false)} />}
          {!unlocking && tab === "words" && <WordsScreen state={state} unlock={unlock} />}
          {!unlocking && tab === "settings" && <SettingsScreen state={state} signIn={signIn} unlock={unlock} />}
        </NoticeProvider>
      </AboveBar>
    </ConnectionProvider>
  )
}

/** In res/drawable. */
const SMILE = { uri: "smile" }

function TabBar({ tab, choose }: { tab: Tab; choose: (tab: Tab) => void }) {
  const { right, bottom, left } = useInsets()
  return (
    <View
      style={[styles.bar, { paddingRight: right + 8, paddingBottom: bottom + 6, paddingLeft: left + 8 }]}
      accessibilityRole="tablist"
    >
      {TABS.map(({ id, name, icon }) => {
        const selected = id === tab
        return (
          <Press
            key={id}
            style={styles.tab}
            onPress={() => choose(id)}
            accessibilityRole="tab"
            accessibilityLabel={name}
            accessibilityState={{ selected }}
          >
            <Icon name={icon} color={selected ? "ink" : "quiet"} size={26} />
            <Image source={SMILE} tintColor={colors.voice} style={[styles.smile, !selected && styles.unseen]} />
          </Press>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  shown: { flex: 1 },
  hidden: { display: "none" },
  bar: { flexDirection: "row", gap: 4, paddingTop: 4, backgroundColor: colors.ground },
  tab: { flex: 1, minHeight: 54, alignItems: "center", justifyContent: "center", gap: 5, borderRadius: 28 },
  smile: { width: 16, height: 5 },
  unseen: { opacity: 0 },
})
