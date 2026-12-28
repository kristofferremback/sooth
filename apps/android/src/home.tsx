import { clock, day } from "@sooth/client/time"
import { Fragment, useEffect, useRef, useState } from "react"
import { AccessibilityInfo, Animated, BackHandler, Easing, StyleSheet, View } from "react-native"
import { colors, useWide } from "./look"
import { Mark } from "./mark"
import NativeSooth, { type RecentText, type Refusal, type SoothState } from "./NativeSooth"
import { openWeb, server } from "./server"
import { Problem, SignInButton, type SignIn } from "./sign-in"
import { Button, Labelled, Press, Screen, Title, useMoment, Words } from "./ui"

/** Beyond this the newest text is set smaller, and folded until someone wants all of it. */
const LONG = 500
/** More than fits in the lines of a closed text. */
const PREVIEW_LENGTH = 600
/** Older texts that are there from the start, so that what comes after them isn't far. */
const OLDER = 5
const COPIED_MS = 2_000

export function Home({ state, recent, signIn }: { state: SoothState; recent: RecentText[]; signIn: SignIn }) {
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [isCopied, startCopied] = useMoment(COPIED_MS)
  const [openId, setOpenId] = useState<string | null>(null)
  const [showsAll, setShowsAll] = useState(false)
  const [newest, ...rest] = recent
  const older = showsAll ? rest : rest.slice(0, OLDER)

  useEffect(() => {
    if (!openId) return
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setOpenId(null)
      return true
    })
    return () => subscription.remove()
  }, [openId])

  const actions = (text: RecentText) => ({
    text,
    copied: isCopied && copiedId === text.id,
    copy() {
      NativeSooth.copy(text.text)
      setCopiedId(text.id)
      startCopied()
    },
    open: openId === text.id,
    toggle: () => setOpenId(openId === text.id ? null : text.id),
  })
  return (
    <Screen>
      <View style={styles.header}>
        <View style={styles.brand} accessible accessibilityLabel="Sooth">
          <Mark size={36} expression={isCopied ? "written" : "rest"} />
          <Words size="heading" voice="heading">
            Sooth
          </Words>
        </View>
        <BubbleSwitch on={state.bubbleShown} />
      </View>

      {!state.signedIn && (
        <View style={styles.signedOut}>
          <Labelled>
            <Title>You’re signed out</Title>
            <Words textBreakStrategy="balanced">
              {state.unsentTakes
                ? `Sign in again to use the bubble and to send ${recordings(state.unsentTakes)}.`
                : "Sign in again to use the bubble."}
            </Words>
            <Problem>{signIn.problem}</Problem>
            <SignInButton signIn={signIn} />
          </Labelled>
        </View>
      )}
      {state.signedIn && state.lateTakes > 0 && (
        <Labelled>
          <Words color="quiet" accessibilityLiveRegion="polite" style={styles.unsent}>
            {recordings(state.lateTakes)} {state.lateTakes === 1 ? "is" : "are"} waiting to be sent.
          </Words>
        </Labelled>
      )}

      {state.signedIn && state.refusal && <Refused refusal={state.refusal} />}

      {newest && <Newest key={newest.id} {...actions(newest)} primary={state.signedIn} />}
      {!newest && state.signedIn && <Empty shown={state.bubbleShown} />}
      {older.map((text, i) => {
        const name = day(text.createdAt)
        return (
          <Fragment key={text.id}>
            {(i === 0 || day(older[i - 1]!.createdAt) !== name) && (
              <Labelled>
                <Heading>{name}</Heading>
              </Labelled>
            )}
            <Older {...actions(text)} />
          </Fragment>
        )
      })}
      {older.length < rest.length && (
        <Labelled>
          <Button onPress={() => setShowsAll(true)}>Show {rest.length - older.length} more</Button>
        </Labelled>
      )}

      <Labelled>
        <Heading>On the web</Heading>
        <WebLink path="/">Takes</WebLink>
        <WebLink path="/words">Words Sooth should know</WebLink>
        <WebLink path="/settings">Settings</WebLink>
        <View style={styles.account}>
          <Words color="quiet">{state.email}</Words>
          <SignOut unsent={state.unsentTakes} signOut={signIn.signOut} />
        </View>
      </Labelled>
    </Screen>
  )
}

const recordings = (count: number) => `${count}\u00a0recording${count === 1 ? "" : "s"}`

function Heading({ children }: { children: string }) {
  return (
    <Words size="heading" voice="heading" accessibilityRole="header" style={styles.heading}>
      {children}
    </Words>
  )
}

function Empty({ shown }: { shown: boolean }) {
  return (
    <Labelled>
      <Title>Your texts will show up here</Title>
      <Words>
        {shown
          ? "Tap a text field in any app, and the bubble appears with the keyboard. Tap it, talk, and tap the checkmark. Sooth types what you meant."
          : "The bubble is switched off. Switch it on, and it appears when you tap a text field."}
      </Words>
    </Labelled>
  )
}

interface TextProps {
  text: RecentText
  copied: boolean
  copy: () => void
  open: boolean
  toggle: () => void
}

/** Its button is the one thing to do on the screen, unless signing in is. */
function Newest({ text, copied, copy, open, toggle, primary }: TextProps & { primary: boolean }) {
  const wide = useWide()
  const long = text.text.length > LONG
  const name = day(text.createdAt)
  return (
    <Labelled
      label={
        <Words
          size="small"
          color="quiet"
          style={[styles.time, wide && (long ? styles.besideReading : styles.besideLatest)]}
        >
          {name === "Today" ? clock(text.createdAt) : `${name} at ${clock(text.createdAt)}`}
        </Words>
      }
    >
      <Words
        size={long ? "reading" : wide ? "latestWide" : "latest"}
        voice="written"
        selectable
        numberOfLines={long && !open ? 8 : undefined}
        style={styles.reading}
      >
        {text.text}
      </Words>
      <View style={styles.tools}>
        <Button
          primary={primary}
          onPress={copy}
          accessibilityLiveRegion="polite"
          style={primary ? styles.copy : undefined}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
        {long && (
          <Button onPress={toggle} accessibilityState={{ expanded: open }}>
            {open ? "Show less" : "Show all"}
          </Button>
        )}
      </View>
    </Labelled>
  )
}

function Older({ text, copied, copy, open, toggle }: TextProps) {
  const wide = useWide()
  const at = clock(text.createdAt)
  const copyButton = (
    <Button
      onPress={copy}
      accessibilityLabel={copied ? "Copied" : `Copy the text from ${at}`}
      accessibilityLiveRegion="polite"
      style={wide ? styles.copyBeside : undefined}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  )
  return (
    <Labelled
      label={
        <View style={wide ? undefined : styles.olderTop}>
          <Words size="small" color="quiet" style={[styles.time, wide && styles.besideTake]}>
            {at}
          </Words>
          {!wide && copyButton}
        </View>
      }
    >
      <View style={[styles.older, !wide && styles.underTop]}>
        {open ? (
          <View style={styles.olderText}>
            <Words size="reading" selectable style={styles.reading}>
              {text.text}
            </Words>
            <Button onPress={toggle} accessibilityState={{ expanded: true }}>
              Close
            </Button>
          </View>
        ) : (
          <Press
            style={[styles.olderText, styles.preview]}
            onPress={toggle}
            accessibilityRole="button"
            accessibilityState={{ expanded: false }}
          >
            <Words size="take" numberOfLines={3}>
              {text.text.slice(0, PREVIEW_LENGTH)}
            </Words>
          </Press>
        )}
        {wide && copyButton}
      </View>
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
function Refused({ refusal: { text, action, path } }: { refusal: Refusal }) {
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
            onPress={async () => setProblem(await openWeb(server + path))}
            accessibilityHint="Opens in your browser"
          >
            {action}
          </Button>
        )}
      </Labelled>
    </View>
  )
}

function WebLink({ path, children }: { path: string; children: string }) {
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <>
      <Press
        style={styles.link}
        onPress={async () => setProblem(await openWeb(server + path))}
        accessibilityRole="link"
        accessibilityHint="Opens in your browser"
      >
        <Words style={styles.linkText}>{children}</Words>
      </Press>
      <Problem>{problem}</Problem>
    </>
  )
}

/** Acts on the second press when something would be lost. A double tap counts as one. */
function SignOut({ unsent, signOut }: { unsent: number; signOut: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [armed, arm] = useMoment(5_000)
  const armedAt = useRef(0)
  const press = () => {
    if (unsent > 0 && !armed) {
      armedAt.current = Date.now()
      return arm()
    }
    if (unsent > 0 && Date.now() - armedAt.current < 400) return
    setBusy(true)
    void signOut().finally(() => setBusy(false))
  }
  return (
    <Button danger={armed && unsent > 0} disabled={busy} onPress={press} accessibilityLiveRegion="polite">
      {busy ? "Signing out" : armed && unsent > 0 ? `Sign out and lose ${recordings(unsent)}` : "Sign out"}
    </Button>
  )
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 16,
    marginBottom: 28,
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
  heading: { marginTop: 44, marginBottom: 4 },
  time: { fontVariant: ["tabular-nums"] },
  // In a column of its own the time stands on the line of the text's first words, and so does the button.
  besideLatest: { marginTop: 16 },
  besideReading: { marginTop: 7 },
  besideTake: { marginTop: 3 },
  copyBeside: { marginTop: -11 },
  reading: { maxWidth: 580 },
  tools: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8, marginTop: 16 },
  copy: { minWidth: 104 },
  olderTop: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 20,
    minHeight: 48,
  },
  older: { flexDirection: "row", gap: 24, alignItems: "flex-start" },
  olderText: { flex: 1 },
  // The row above is as high as its button needs, which is more than the time in it does.
  underTop: { marginTop: -8 },
  preview: { minHeight: 48, paddingBottom: 16 },
  link: { minHeight: 48, justifyContent: "center", alignSelf: "flex-start" },
  linkText: { textDecorationLine: "underline" },
  account: { marginTop: 40 },
})
