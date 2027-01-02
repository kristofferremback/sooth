import { describeSearch, findInRecording } from "@sooth/client/find"
import { fillIn } from "@sooth/client/snippets"
import type { Take, TakePagesState } from "@sooth/client/take-pages"
import { day } from "@sooth/client/time"
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react"
import { AccessibilityInfo, AppState, StyleSheet, View } from "react-native"
import { never, useConnection, useSnippets } from "./account"
import type { Tab } from "./home"
import { colors, useWide } from "./look"
import NativeSooth, { type RecentText, type Refusal, type SoothState } from "./NativeSooth"
import { News, NewsItem, useNotice } from "./notice"
import { Columns, Held, Loading, Spot, StoneList } from "./one-stone"
import { Row } from "./row"
import { useRuns } from "./run-again"
import { explain, openWeb, server } from "./server"
import { SignOut } from "./settings"
import { SignInButton, type SignIn } from "./sign-in"
import { HeldTake, TakeRow, type Item } from "./take"
import { Pin } from "./tries"
import { Button, Failure, Problem, Title, useBack, useMoment, Words } from "./ui"

const COPIED_MS = 2_000

/** Without the recovery key there is nothing to fetch: the phone has its own last texts. */
const NOTHING: TakePagesState = { takes: [], status: "all" }
const none = () => NOTHING
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)

/** Newest first. A text is on the phone before the server has the take, and stays when that can't be reached. */
function merge(takes: Take[], recent: RecentText[]): Item[] {
  const items = new Map<string, Item>(recent.map((text) => [text.id, { ...text, take: null }]))
  for (const take of takes) {
    const { id, createdAt, durationMs } = take
    const { text, raw, cleanup } = take.opened ?? items.get(id) ?? { text: null, raw: null, cleanup: null }
    items.set(id, { id, createdAt, durationMs, text, raw, cleanup, take })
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
  /** What someone opened, or waits for. */
  openId: string | null
  setOpenId: Dispatch<SetStateAction<string | null>>
}) {
  const { state, recent, signIn, search, visible, choose, unlock, setOpenId } = props
  const { account, error: notConnected, connect } = useConnection()
  const say = useNotice()
  const pages = account?.live?.takes
  const loaded = useSyncExternalStore(pages?.subscribe ?? never, pages?.getState ?? none)
  const { takes, error } = loaded
  const connecting = state.signedIn && (!account || (state.unlocked && !pages))
  const status = !connecting ? loaded.status : notConnected ? "failed" : "loading"
  const snippets = useSnippets(account?.live?.settings)
  const fill = (text: string) => fillIn(text, snippets)
  const { runs, start, stop, keep, drop } = useRuns(account?.live?.runs)

  const searching = search !== null
  const query = search?.trim() ?? ""
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [isCopied, startCopied] = useMoment(COPIED_MS)
  const wide = useWide()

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
    if (wide && visible) setOpenId((id) => (id !== null && runs.has(id) ? id : null))
  }, [newest?.id, query])
  const found = query
    ? items.filter(({ text, raw }) => text !== null && findInRecording({ text: fill(text), raw: raw ?? "" }, query))
    : items

  const locked = state.signedIn && !state.unlocked && !!account?.me.publicKey
  // The stone holds it as long as nothing else is open.
  const first: Stands | null = !state.signedIn
    ? { id: "signed-out", content: <SignedOut unsent={state.unsentTakes} signIn={signIn} /> }
    : searching
      ? null
      : locked
        ? { id: "locked", content: <Locked unlock={unlock} /> }
        : !items.length && status === "all"
          ? { id: "empty", content: <Empty state={state} /> }
          : null
  const rows: (Item | Stands)[] = first ? [first, ...found] : found
  const chosen = visible ? rows.find(({ id }) => id === props.openId) : undefined
  // Beside the list the stone always holds something. In the list it is what someone opened.
  const held = visible ? (chosen ?? first ?? (wide && !searching ? newest : undefined)) : undefined
  const closes = !!chosen && chosen !== first && !(wide && chosen === newest)
  const close = () => setOpenId(null)
  useBack(visible && closes, close)
  const [covered, setCovered] = useState(0)
  /** The step of it that someone doesn't want to see any more. */
  const [closedUpdate, setClosedUpdate] = useState<string | null>(null)

  const hold = (held: Item | Stands, order: number) =>
    "content" in held ? (
      <Held key={held.id} id={held.id} order={order} foot={false}>
        {held.content}
        <View style={styles.mouth}>
          <Spot width={54} />
        </View>
      </Held>
    ) : (
      <HeldTake
        key={held.id}
        item={held}
        expected={status !== "all"}
        order={order}
        close={closes ? close : undefined}
        copied={isCopied && copiedId === held.id}
        copy={(text) => {
          NativeSooth.copy(text)
          setCopiedId(held.id)
          startCopied()
        }}
        run={runs.get(held.id)}
        fill={fill}
        pin={account?.live && <Pin id={held.id} settings={account.live.settings} />}
        start={(take) => {
          setOpenId(held.id)
          void start(take)
        }}
        stop={stop}
        keep={keep}
        drop={() => drop(held.id)}
        remove={async () => {
          try {
            await account!.live!.deleteTake(held.id)
            setOpenId((id) => (id === held.id ? null : id))
            await NativeSooth.changeRecentText(held.id, null)
          } catch (error) {
            return say({ text: explain(error), failed: true })
          }
          AccessibilityInfo.announceForAccessibility("Deleted")
        }}
      />
    )
  const list = (
    <Columns held={held && hold(held, rows.indexOf(held))}>
      <StoneList
        items={rows}
        openId={held?.id ?? null}
        visible={visible}
        press={(id) => setOpenId((open) => (id === open && !wide ? null : id))}
        renderAbove={(item, index) => {
          if ("content" in item) return null
          const later = rows[index - 1]
          const isFirst = !later || "content" in later || midnight(later.createdAt) !== midnight(item.createdAt)
          return isFirst && <DayHeading at={item.createdAt} />
        }}
        renderRow={(item, press) =>
          "content" in item ? (
            <Row icon={item.id === "empty" ? "stone" : "lock"} name={NAMES[item.id]} onPress={press} />
          ) : (
            <TakeRow
              item={item}
              query={query}
              held={item.id === held?.id}
              run={runs.get(item.id)}
              fill={fill}
              press={press}
            />
          )
        }
        renderHeld={hold}
        extraData={[held, copiedId, isCopied, query, status, runs, snippets]}
        keyboardDismissMode="on-drag"
        onEndReached={() => status === "more" && void pages?.loadMore()}
        onEndReachedThreshold={1}
        header={
          query !== "" && (
            <Words color="quiet" accessibilityLiveRegion="polite" style={styles.line}>
              {describeSearch(found.length, items.length, status)}
            </Words>
          )
        }
        footer={
          <View style={[styles.end, { marginBottom: covered }]}>
            {!state.signedIn && <SignOut email={state.email} unsent={state.unsentTakes} signOut={signIn.signOut} />}
            {status === "loading" && <Loading />}
            {pages && status === "failed" && <Failure error={error} retry={pages.loadMore} />}
            {state.signedIn && !account && notConnected !== null && <Failure error={notConnected} retry={connect} />}
          </View>
        }
      />
    </Columns>
  )
  return (
    <>
      {list}
      {/* It would be in the way of what someone reads. */}
      {!searching && !closes && (
        <News setHeight={setCovered}>
          {state.signedIn && state.refusal && <Refused refusal={state.refusal} choose={choose} />}
          {state.signedIn && state.lateTakes > 0 && (
            <NewsItem
              text={`${recordings(state.lateTakes)} ${state.lateTakes === 1 ? "is" : "are"} waiting to be sent.`}
            />
          )}
          {state.update !== closedUpdate && <Update step={state.update} close={() => setClosedUpdate(state.update)} />}
        </News>
      )}
    </>
  )
}

/** What there is to do first. */
interface Stands {
  id: "signed-out" | "locked" | "empty"
  content: ReactNode
}
const NAMES = { "signed-out": "You’re signed out", locked: "Your older texts are locked", empty: "How it works" }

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
    <View>
      <Title>You’re signed out</Title>
      <Words textBreakStrategy="balanced">
        {unsent
          ? `Sign in again to use Sooth and to send ${recordings(unsent)}.`
          : "Sign in again to use Sooth."}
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
        Your older texts, your words and your settings are encrypted, and can’t be read until this phone has your recovery key.
      </Words>
      <Button primary onPress={unlock}>
        Enter your recovery key
      </Button>
    </View>
  )
}

function Empty({ state: { accessibility, bubbleShown } }: { state: SoothState }) {
  return (
    <>
      <Title>What you say will show up here</Title>
      <Words>
        {accessibility === "off"
          ? "Tap a text field in any app, then the keyboard icon at the bottom of the screen, and choose Sooth. Tap the stone, talk, and tap the checkmark. Sooth types what you meant."
          : bubbleShown
            ? "Tap a text field in any app, and the bubble appears with the keyboard. Tap it, talk, and tap the checkmark. Sooth types what you meant."
            : "The bubble is switched off. Switch it on in Settings, and it appears when you tap a text field."}
      </Words>
    </>
  )
}

/** One that can be told from what it lies on. */
const NewsButton = (props: ComponentProps<typeof Button>) => <Button {...props} style={styles.button} />

function Update({ step, close }: { step: string; close: () => void }) {
  const say = useNotice()
  if (step === "NONE") return null
  if (step === "COMING") return <NewsItem text="Getting the new version." close={close} />
  const restart = async () => {
    if (!(await NativeSooth.finishUpdate())) say({ text: "Finish what you’re saying first", failed: true })
  }
  return step === "READY" ? (
    <NewsItem
      text="The new version is here."
      button={<NewsButton onPress={restart}>Restart to update</NewsButton>}
      close={close}
    />
  ) : (
    <NewsItem
      text="A new version is out."
      button={<NewsButton onPress={() => NativeSooth.startUpdate()}>Update</NewsButton>}
      close={close}
    />
  )
}

/** The server doesn't take a recording as things are. The bubble has said the same. */
function Refused({ refusal: { text, action, path }, choose }: { refusal: Refusal; choose: (tab: Tab) => void }) {
  const isHere = path === "/app/settings"
  const [problem, setProblem] = useState<string | null>(null)
  const button = action && (
    <NewsButton
      onPress={async () => (isHere ? choose("settings") : setProblem(await openWeb(server + path)))}
      accessibilityHint={isHere ? undefined : "Opens in your browser"}
    >
      {action}
    </NewsButton>
  )
  return (
    <NewsItem text={text} button={button}>
      <Problem>{problem}</Problem>
    </NewsItem>
  )
}

const styles = StyleSheet.create({
  end: { paddingHorizontal: 14, paddingBottom: 8 },
  day: { paddingTop: 12, paddingBottom: 4, paddingHorizontal: 14 },
  line: { paddingHorizontal: 14, paddingVertical: 8 },
  button: { alignSelf: "center", backgroundColor: colors.edge },
  why: { gap: 14 },
  mouth: { alignItems: "center", marginTop: 26 },
})
