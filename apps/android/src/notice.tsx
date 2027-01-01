import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { colors } from "./look"
import { useColumns, useUnder } from "./one-stone"
import { IconButton, pebble, Words } from "./ui"

export interface Notice {
  text: string
  failed?: boolean
}

const NoticeContext = createContext<Notice | null>(null)
const SayContext = createContext<(notice: Notice | null) => void>(() => {})
/** Says something right above the dock, where it moves nothing. Null takes it away. */
export const useNotice = () => useContext(SayContext)

/** A notice is about what is on `screen`, and would cover something on the next one. */
export function NoticeProvider({ screen, children }: { screen: string; children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null)
  useEffect(() => setNotice(null), [screen])
  useEffect(() => {
    // Failures stay until something else happens.
    if (!notice || notice.failed) return
    const timer = setTimeout(() => setNotice(null), 3_000)
    return () => clearTimeout(timer)
  }, [notice])
  return (
    <SayContext value={setNotice}>
      <NoticeContext value={notice}>{children}</NoticeContext>
    </SayContext>
  )
}

/** It is always there, because TalkBack only reads what changes in a region that it knows. */
export function NoticePlace() {
  const notice = useContext(NoticeContext)
  const say = useNotice()
  return (
    <View style={[styles.place, { bottom: useUnder() }]} pointerEvents="box-none" accessibilityLiveRegion="polite">
      {notice && (
        <Bar close={notice.failed && (() => say(null))}>
          <Words style={styles.text}>{notice.text}</Words>
        </Bar>
      )}
    </View>
  )
}

function Bar({ close, children }: { close?: false | (() => void); children: ReactNode }) {
  return (
    <View style={styles.notice}>
      {children}
      {close && <IconButton icon="close" label="Close" onPress={close} />}
    </View>
  )
}

/** What is so for a while, over the end of a list. `setHeight` is told how much of that it covers. */
export function News({ setHeight, children }: { setHeight: (height: number) => void; children: ReactNode }) {
  const { isWide, width } = useColumns()
  const right = isWide ? width + 20 : 6
  useEffect(() => () => setHeight(0), [])
  return (
    <View
      style={[styles.place, styles.news, { bottom: useUnder(), right }]}
      pointerEvents="box-none"
      onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}
    >
      {children}
    </View>
  )
}

export function NewsItem(props: { text: string; button?: ReactNode; close?: () => void; children?: ReactNode }) {
  const { text, button, close, children } = props
  return (
    <Bar close={close}>
      <View style={styles.text}>
        <Words accessibilityLiveRegion="polite">{text}</Words>
        {children}
      </View>
      {button}
    </Bar>
  )
}

const styles = StyleSheet.create({
  place: { position: "absolute", right: 6, left: 6 },
  news: { gap: 6 },
  notice: {
    minHeight: 56,
    paddingLeft: 20,
    paddingRight: 6,
    ...pebble(28, 22),
    backgroundColor: colors.raised,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  text: { flex: 1, paddingVertical: 12 },
})
