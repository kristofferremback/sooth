import { describeSearch, findInRecording } from "@sooth/client/find"
import { fillIn } from "@sooth/client/snippets"
import type { Take, TakePagesState } from "@sooth/client/take-pages"
import { day } from "@sooth/client/time"
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import { AccessibilityInfo, AppState, FlatList, StyleSheet, View, type HostInstance } from "react-native"
import { AboveStone, Stone } from "./above-stone"
import { never, useConnection, useSnippets } from "./account"
import type { Tab } from "./home"
import { useWide } from "./look"
import NativeSooth, { type RecentText, type Refusal, type SoothState } from "./NativeSooth"
import { useNotice } from "./notice"
import { useRuns } from "./run-again"
import { explain, openWeb, server } from "./server"
import { SignOut } from "./settings"
import { SignInButton, type SignIn } from "./sign-in"
import { HeldTake, TakeRow, type Item } from "./take"
import {
  Button,
  Failure,
  Loading,
  Problem,
  StoneFoot,
  Title,
  useBack,
  useInsets,
  useMoment,
  Words,
} from "./ui"

const COPIED_MS = 2_000

/** Without the recovery key there is nothing to fetch: the phone has its own last texts. */
const NOTHING: TakePagesState = { takes: [], status: "all" }
const none = () => NOTHING
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)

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
  /** What someone is looking for, or null when they aren't searching. */
  search: string | null
  visible: boolean
  choose: (tab: Tab) => void
  unlock: () => void
}) {
  const { state, recent, signIn, search, visible, choose, unlock } = props
  const { account, error: notConnected, connect } = useConnection()
  const say = useNotice()
  const pages = account?.live?.takes
  const loaded = useSyncExternalStore(pages?.subscribe ?? never, pages?.getState ?? none)
  const { takes, error } = loaded
  const connecting = state.signedIn && state.unlocked && !pages
  const status = !connecting ? loaded.status : notConnected ? "failed" : "loading"
  const snippets = useSnippets(account?.live?.settings)
  const fill = (text: string) => fillIn(text, snippets)
  const { runs, start, stop, keep, drop } = useRuns(account?.live?.runs)

  const searching = search !== null
  const query = search?.trim() ?? ""
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [isCopied, startCopied] = useMoment(COPIED_MS)
  const wide = useWide()
  /** What someone opened, or waits for. */
  const [chosenId, setChosenId] = useState<string | null>(null)

  const tryAgain = () => {
    if (pages?.getState().status === "failed") void pages.loadMore()
  }
  useEffect(() => void pages?.loadMore(), [pages])
  useEffect(() => {
    const returns = AppState.addEventListener("change", (state) => state === "active" && tryAgain())
    return () => returns.remove()
  }, [pages])
  useEffect(() => {
    if (status === "more" && query) void pages?.loadMore()
  }, [status, query])

  const items = merge(takes, recent)
  const newest = items[0]
  useEffect(() => {
    // What someone just said matters more, unless they wait for the one in the stone.
    if (wide) setChosenId((id) => (id !== null && runs.has(id) ? id : null))
  }, [newest?.id, query])
  const chosen = items.find(({ id }) => id === chosenId)
  // Beside the list the stone always holds something. In the list it is what someone opened.
  const held = chosen ?? (wide && !searching && state.signedIn ? newest : undefined)
  const found = query
    ? items.filter(
        ({ text, take }) =>
          text !== null && findInRecording({ text: fill(text), raw: take?.opened?.raw ?? "" }, query),
      )
    : items
  // Only when that changes what there is to see.
  const closes = chosen && (wide ? chosen !== newest : found.includes(chosen))
  useBack(visible && !!closes, () => setChosenId(null))

  const list = useRef<FlatList<Item>>(null)
  const sheet = useRef<HostInstance>(null)
  const scrolled = useRef(0)
  /** Again until it is there: the list only gets as long as what opened in it a few frames later. */
  const scrollTo = (offset: number, tries = 15) => {
    list.current?.scrollToOffset({ offset, animated: false })
    requestAnimationFrame(() => {
      if (tries && Math.abs(scrolled.current - offset) > 1) scrollTo(offset, tries - 1)
    })
  }
  const entries = useRef(new Map<string, HostInstance>())
  const pressed = useRef<{ entry: HostInstance; top: number } | null>(null)
  const press = (id: string) => {
    const entry = entries.current.get(id)!
    pressed.current = { entry, top: entry.getBoundingClientRect().top }
    setChosenId(id === chosenId ? null : id)
  }
  const { top: statusBar } = useInsets()
  // It stays under the finger when another one closes above it, or moves until all of it can be seen.
  useLayoutEffect(() => {
    if (!pressed.current) return
    const { entry, top } = pressed.current
    pressed.current = null
    const [now, room] = [entry.getBoundingClientRect(), sheet.current!.getBoundingClientRect()]
    if (!now.height) return
    const highest = room.top + statusBar + 8
    const offset = scrolled.current + now.top - Math.max(highest, Math.min(top, room.bottom - now.height - 8))
    scrollTo(Math.max(0, offset))
  }, [chosenId])

  const locked = state.signedIn && !state.unlocked && !!account?.me.publicKey
  const heldTake = held && (
    <HeldTake
      key={held.id}
      item={held}
      close={wide ? undefined : () => press(held.id)}
      copied={isCopied && copiedId === held.id}
      copy={(text) => {
        NativeSooth.copy(text)
        setCopiedId(held.id)
        startCopied()
      }}
      run={runs.get(held.id)}
      fill={fill}
      start={(take) => {
        setChosenId(held.id)
        void start(take)
      }}
      stop={stop}
      keep={keep}
      drop={() => drop(held.id)}
      remove={async () => {
        try {
          await pages!.remove(held.id)
          setChosenId((id) => (id === held.id ? null : id))
          await NativeSooth.changeRecentText(held.id, null)
        } catch (error) {
          return say({ text: explain(error), failed: true })
        }
        AccessibilityInfo.announceForAccessibility("Deleted")
      }}
    />
  )
  const stone =
    wide && heldTake ? (
      heldTake
    ) : !state.signedIn ? (
      <SignedOut unsent={state.unsentTakes} signIn={signIn} />
    ) : searching ? null : locked ? (
      <Locked unlock={unlock} />
    ) : items.length ? null : status === "all" ? (
      <Empty shown={state.bubbleShown} />
    ) : (
      <StoneFoot expression={status === "failed" ? "rest" : "chewing"} />
    )

  return (
    <AboveStone stone={stone}>
      <View ref={sheet} collapsable={false} style={styles.fill}>
        <FlatList
          ref={list}
          data={found}
          keyExtractor={({ id }) => id}
          renderItem={({ item, index }) => {
            const { id, createdAt } = item
            const later = found[index - 1]
            const isOpen = !wide && id === held?.id
            return (
              <>
                {(!later || midnight(later.createdAt) !== midnight(createdAt)) && <DayHeading at={createdAt} />}
                <View
                  collapsable={false}
                  ref={(entry) => {
                    if (!entry) return
                    entries.current.set(id, entry)
                    return () => void entries.current.delete(id)
                  }}
                >
                  <Stone off={!isOpen} style={styles.opened}>
                    <TakeRow
                      item={item}
                      query={query}
                      opens={!wide}
                      held={id === held?.id}
                      run={runs.get(id)}
                      fill={fill}
                      press={() => press(id)}
                    />
                    {isOpen && heldTake}
                  </Stone>
                </View>
              </>
            )
          }}
          extraData={[held, wide, copiedId, isCopied, query, status, runs, snippets]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onScroll={({ nativeEvent }) => (scrolled.current = nativeEvent.contentOffset.y)}
          scrollEventThrottle={16}
          onEndReached={() => status === "more" && void pages?.loadMore()}
          onEndReachedThreshold={1}
          ListHeaderComponent={
            <View style={{ paddingTop: statusBar }}>
              {state.signedIn && state.lateTakes > 0 && (
                <Words color="quiet" accessibilityLiveRegion="polite" style={styles.line}>
                  {recordings(state.lateTakes)} {state.lateTakes === 1 ? "is" : "are"} waiting to be sent.
                </Words>
              )}
              {state.signedIn && state.refusal && <Refused refusal={state.refusal} choose={choose} />}
              {locked && wide && held && (
                <View style={styles.line}>
                  <Locked unlock={unlock} />
                </View>
              )}
              {query !== "" && (
                <Words color="quiet" accessibilityLiveRegion="polite" style={styles.line}>
                  {describeSearch(found.length, items.length, status)}
                </Words>
              )}
            </View>
          }
          ListFooterComponent={
            <View style={styles.end}>
              {!state.signedIn && (
                <SignOut email={state.email} unsent={state.unsentTakes} signOut={signIn.signOut} />
              )}
              {status === "loading" && items.length > 0 && <Loading />}
              {pages && status === "failed" && <Failure error={error} retry={pages.loadMore} />}
              {state.signedIn && !account && notConnected !== null && <Failure error={notConnected} retry={connect} />}
            </View>
          }
        />
      </View>
    </AboveStone>
  )
}

/** Only made for what is on the screen: finding the words for a date is slow. */
function DayHeading({ at }: { at: number }) {
  return (
    <Words size="small" voice="firm" color="quiet" accessibilityRole="header" style={styles.day}>
      {day(at)}
    </Words>
  )
}

function SignedOut({ unsent, signIn }: { unsent: number; signIn: SignIn }) {
  return (
    <View style={styles.message}>
      <Title>You’re signed out</Title>
      <Words textBreakStrategy="balanced">
        {unsent ? `Sign in again to use the bubble and to send ${recordings(unsent)}.` : "Sign in again to use the bubble."}
      </Words>
      <Problem>{signIn.problem}</Problem>
      <SignInButton signIn={signIn} />
    </View>
  )
}

/** The phone has only its own last texts, until it can open the rest. */
function Locked({ unlock }: { unlock: () => void }) {
  return (
    <View style={styles.why}>
      <Words textBreakStrategy="balanced">
        Your older texts, your words and your settings are locked until this phone has your recovery key.
      </Words>
      <Button primary onPress={unlock}>
        Enter your recovery key
      </Button>
    </View>
  )
}

function Empty({ shown }: { shown: boolean }) {
  return (
    <>
      <Title>What you say will show up here</Title>
      <Words>
        {shown
          ? "Tap a text field in any app, and the bubble appears with the keyboard. Tap it, talk, and tap the checkmark. Sooth types what you meant."
          : "The bubble is switched off. Switch it on in Settings, and it appears when you tap a text field."}
      </Words>
      <StoneFoot />
    </>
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
    <View style={styles.line}>
      <Words accessibilityLiveRegion="polite" textBreakStrategy="balanced">
        {text}
      </Words>
      <Problem>{problem}</Problem>
      {action && (
        <Button
          onPress={async () => (isHere ? choose("settings") : setProblem(await openWeb(server + path)))}
          accessibilityHint={isHere ? undefined : "Opens in your browser"}
        >
          {action}
        </Button>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  end: { paddingHorizontal: 14, paddingBottom: 8 },
  opened: { marginVertical: 4, paddingTop: 4, paddingHorizontal: 14, borderTopLeftRadius: 34, borderTopRightRadius: 34 },
  day: { marginTop: 10, paddingHorizontal: 14 },
  line: { paddingHorizontal: 14, paddingVertical: 8 },
  why: { gap: 10, paddingBottom: 8 },
  message: { paddingBottom: 14 },
})
