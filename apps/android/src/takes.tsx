import { describeSearch, findInRecording } from "@sooth/client/find"
import { TakePages, type Take, type TakePagesState } from "@sooth/client/take-pages"
import { day } from "@sooth/client/time"
import type { OpenedRecording, RecordingSummary } from "@sooth/protocol"
import { useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { AccessibilityInfo, Animated, AppState, Easing, FlatList, StyleSheet, View } from "react-native"
import { useConnection } from "./account"
import type { Tab } from "./home"
import { colors } from "./look"
import { Mark } from "./mark"
import NativeSooth, { type RecentText, type Refusal, type SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { useRuns } from "./run-again"
import { explain, openWeb, server } from "./server"
import { SignOut } from "./settings"
import { SignInButton, type SignIn } from "./sign-in"
import { TakeView, type Item } from "./take"
import { stopPlaying } from "./take-player"
import {
  BehindStatusBar,
  Button,
  Failure,
  Heading,
  Input,
  Labelled,
  Loading,
  Press,
  Problem,
  Title,
  useBack,
  useInsets,
  useMoment,
  useScreenPadding,
  Words,
} from "./ui"

const COPIED_MS = 2_000

/** Without the recovery key there is nothing to fetch: the phone has its own last texts. */
const NOTHING: TakePagesState = { takes: [], status: "all" }
const none = () => NOTHING
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)
const never = () => () => {}

const openTake = async ({ payload, ...summary }: RecordingSummary) =>
  ({ ...summary, ...JSON.parse(await NativeSooth.openPayload(summary.id, payload)) }) as OpenedRecording

/** Newest first. A text is on the phone before the server has the take, and stays when that can't be reached. */
function merge(takes: Take[], recent: RecentText[]): Item[] {
  const items = new Map<string, Item>(recent.map((text) => [text.id, { ...text, take: null }]))
  for (const take of takes) {
    const { id, createdAt, opened } = take
    items.set(id, { id, createdAt, text: opened?.text ?? items.get(id)?.text ?? null, take })
  }
  return [...items.values()].sort((a, b) => b.createdAt - a.createdAt)
}

export const recordings = (count: number) => `${count}\u00a0recording${count === 1 ? "" : "s"}`

export function Takes(props: {
  state: SoothState
  recent: RecentText[]
  signIn: SignIn
  visible: boolean
  choose: (tab: Tab) => void
  unlock: () => void
}) {
  const { state, recent, signIn, visible, choose, unlock } = props
  const { account, error: notConnected, connect } = useConnection()
  const api = account?.api
  const say = useNotice()
  const pages = useMemo(() => (api && state.unlocked ? new TakePages(api, openTake) : null), [api, state.unlocked])
  const loaded = useSyncExternalStore(pages?.subscribe ?? never, pages?.getState ?? none)
  const { takes, error } = loaded
  const connecting = state.signedIn && state.unlocked && !pages
  const status = !connecting ? loaded.status : notConnected ? "failed" : "loading"
  const { runs, start, keep, drop } = useRuns(account, pages)

  const [typed, setTyped] = useState("")
  const query = useDeferredValue(typed.trim())
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [isCopied, startCopied] = useMoment(COPIED_MS)
  const [openId, setOpenId] = useState<string | null>(null)
  useBack(visible && openId !== null, () => setOpenId(null))

  // Nobody asked for the new ones, so when that fails the list stays as it is until the next time.
  const refresh = () => {
    if (!pages) return
    void (pages.getState().status === "failed" ? pages.loadMore() : pages.loadNew().catch(() => {}))
  }
  useEffect(() => void pages?.loadMore(), [pages])
  useEffect(refresh, [recent[0]?.id, state.unsentTakes])
  useEffect(() => {
    const returns = AppState.addEventListener("change", (state) => state === "active" && refresh())
    return () => returns.remove()
  }, [pages])
  useEffect(() => {
    if (status === "more" && query) void pages?.loadMore()
  }, [status, query])

  const list = useRef<FlatList<Row>>(null)
  const scrolled = useRef(0)
  const { top } = useInsets()
  const toggle = (id: string, at: number) => {
    const closes = openId === id
    setOpenId(closes ? null : id)
    // Closing a long one from its end would leave the screen far below it.
    if (closes && at < top) list.current?.scrollToOffset({ offset: scrolled.current + at - top - 14, animated: false })
  }

  const locked = state.signedIn && !state.unlocked && !!account?.me.publicKey
  const items = merge(takes, recent)
  const found = query
    ? items.filter(({ text, take }) => text !== null && findInRecording(take?.opened ?? { text, raw: "" }, query))
    : items
  const rows: Row[] = found.map((item, i) => {
    const newest = !query && i === 0
    const isFirst = i === (query ? 0 : 1)
    const { id } = item
    return {
      id,
      view: (
        <>
          {!newest && (isFirst || midnight(found[i - 1]!.createdAt) !== midnight(item.createdAt)) && (
            <DayHeading at={item.createdAt} />
          )}
          <TakeView
            item={item}
            newest={newest}
            primary={newest && state.signedIn && runs.get(id)?.state !== "done"}
            query={query}
            open={openId === id}
            toggle={(at) => toggle(id, at)}
            copied={isCopied && copiedId === id}
            copy={(text) => {
              NativeSooth.copy(text)
              setCopiedId(id)
              startCopied()
            }}
            run={runs.get(id)}
            runAgain={(take) => void start(take)}
            useNew={keep}
            keepOld={() => drop(id)}
            remove={async () => {
              try {
                await pages!.remove(id)
                stopPlaying(id)
                setOpenId((open) => (open === id ? null : open))
                await NativeSooth.changeRecentText(id, null)
              } catch (error) {
                return say({ text: explain(error), failed: true })
              }
              say({ text: "Deleted" })
            }}
          />
          {newest && locked && <Locked unlock={unlock} />}
        </>
      ),
    }
  })

  return (
    <View style={styles.fill}>
      <FlatList
        ref={list}
        data={rows}
        keyExtractor={({ id }) => id}
        renderItem={({ item }) => <>{item.view}</>}
        contentContainerStyle={[styles.content, useScreenPadding()]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        // Text in a row that was clipped before can't be selected.
        removeClippedSubviews={false}
        onScroll={({ nativeEvent }) => (scrolled.current = nativeEvent.contentOffset.y)}
        onEndReached={() => status === "more" && void pages?.loadMore()}
        onEndReachedThreshold={1}
        ListHeaderComponent={
          <>
            <View style={styles.header}>
              <View style={styles.brand} accessible accessibilityLabel="Sooth">
                <Mark size={36} expression={isCopied ? "written" : "rest"} />
                <Words size="heading" voice="heading">
                  Sooth
                </Words>
              </View>
              <BubbleSwitch on={state.bubbleShown} />
            </View>
            {!state.signedIn && <SignedOut unsent={state.unsentTakes} signIn={signIn} />}
            {state.signedIn && state.lateTakes > 0 && (
              <Labelled>
                <Words color="quiet" accessibilityLiveRegion="polite" style={styles.unsent}>
                  {recordings(state.lateTakes)} {state.lateTakes === 1 ? "is" : "are"} waiting to be sent.
                </Words>
              </Labelled>
            )}
            {state.signedIn && state.refusal && <Refused refusal={state.refusal} choose={choose} />}
            {state.unlocked && state.signedIn && (
              <Input
                style={styles.search}
                accessibilityLabel="Search what you’ve said"
                placeholder="Search what you’ve said"
                onChangeText={setTyped}
                inputMode="search"
                autoCorrect={false}
                spellCheck={false}
              />
            )}
            {query !== "" && (
              <Words color="quiet" accessibilityLiveRegion="polite">
                {describeSearch(found.length, items.length, status)}
              </Words>
            )}
            {!items.length && status === "all" && state.signedIn && (
              <>
                <Empty shown={state.bubbleShown} />
                {locked && <Locked unlock={unlock} />}
              </>
            )}
          </>
        }
        ListFooterComponent={
          <>
            {status === "loading" && <Loading />}
            {pages && status === "failed" && <Failure error={error} retry={pages.loadMore} />}
            {state.signedIn && !account && notConnected !== null && <Failure error={notConnected} retry={connect} />}
            {!state.signedIn && (
              <View style={styles.account}>
                <Words color="quiet">{state.email}</Words>
                <SignOut unsent={state.unsentTakes} signOut={signIn.signOut} />
              </View>
            )}
          </>
        }
      />
      <BehindStatusBar />
    </View>
  )
}

interface Row {
  id: string
  view: ReactNode
}

/** Only made for what is on the screen: finding the words for a date is slow. */
function DayHeading({ at }: { at: number }) {
  return (
    <Labelled>
      <Heading>{day(at)}</Heading>
    </Labelled>
  )
}

function SignedOut({ unsent, signIn }: { unsent: number; signIn: SignIn }) {
  return (
    <View style={styles.signedOut}>
      <Labelled>
        <Title>You’re signed out</Title>
        <Words textBreakStrategy="balanced">
          {unsent
            ? `Sign in again to use the bubble and to send ${recordings(unsent)}.`
            : "Sign in again to use the bubble."}
        </Words>
        <Problem>{signIn.problem}</Problem>
        <SignInButton signIn={signIn} />
      </Labelled>
    </View>
  )
}

/** The phone has only its own last texts, until it can open the rest. */
function Locked({ unlock }: { unlock: () => void }) {
  return (
    <View style={styles.locked}>
      <Labelled>
        <Words textBreakStrategy="balanced">
          Your older takes and their audio are locked. With your recovery key you can play, search and run them again here.
        </Words>
        <Button onPress={unlock}>Enter your recovery key</Button>
      </Labelled>
    </View>
  )
}

function Empty({ shown }: { shown: boolean }) {
  return (
    <Labelled>
      <Title>Your takes will show up here</Title>
      <Words>
        {shown
          ? "Tap a text field in any app, and the bubble appears with the keyboard. Tap it, talk, and tap the checkmark. Sooth types what you meant."
          : "The bubble is switched off. Switch it on, and it appears when you tap a text field."}
      </Words>
    </Labelled>
  )
}

const MOVE = { duration: 240, easing: Easing.bezier(0.3, 0, 0.2, 1), useNativeDriver: true }

/** The stone sits at the edge of the screen when it is on, and away from it when it is off. */
function BubbleSwitch({ on }: { on: boolean }) {
  const place = useRef(new Animated.Value(on ? 1 : 0)).current
  useEffect(() => {
    const toValue = on ? 1 : 0
    // React Native animates also when the system's "remove animations" is on.
    void AccessibilityInfo.isReduceMotionEnabled().then((still) =>
      still ? place.setValue(toValue) : Animated.timing(place, { ...MOVE, toValue }).start(),
    )
  }, [on])
  return (
    <Press
      style={styles.switch}
      onPress={() => NativeSooth.setBubbleShown(!on)}
      accessibilityRole="switch"
      accessibilityLabel="Bubble"
      accessibilityState={{ checked: on }}
    >
      <Words color={on ? "ink" : "quiet"}>{on ? "Bubble on" : "Bubble off"}</Words>
      <View style={styles.track}>
        <Animated.View
          style={{
            opacity: place.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
            transform: [{ translateX: place.interpolate({ inputRange: [0, 1], outputRange: [0, 22] }) }],
          }}
        >
          <Mark size={24} />
        </Animated.View>
      </View>
    </Press>
  )
}

/** The server doesn't take a recording as things are. The bubble has said the same. */
function Refused({
  refusal: { text, action, path },
  choose,
}: {
  refusal: Refusal
  choose: (tab: Tab) => void
}) {
  const isHere = path === "/settings"
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <View style={styles.refused}>
      <Labelled>
        <Words accessibilityLiveRegion="polite" textBreakStrategy="balanced">
          {text}
        </Words>
        <Problem>{problem}</Problem>
        {action && (
          <Button
            style={styles.refusedButton}
            onPress={async () => (isHere ? choose("settings") : setProblem(await openWeb(server + path)))}
            accessibilityHint={isHere ? undefined : "Opens in your browser"}
          >
            {action}
          </Button>
        )}
      </Labelled>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1 },
  header: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 16,
    marginBottom: 20,
  },
  brand: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  switch: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  track: {
    width: 56,
    height: 36,
    borderRadius: 18,
    padding: 4,
    borderWidth: 1,
    borderColor: colors.quiet,
    backgroundColor: colors.lifted,
  },
  signedOut: { marginBottom: 44 },
  unsent: { marginBottom: 24 },
  refused: { marginBottom: 36 },
  refusedButton: { marginTop: 8 },
  search: { marginBottom: 24 },
  locked: { marginTop: 36, gap: 4 },
  account: { marginTop: 40 },
})
