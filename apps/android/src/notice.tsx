import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { colors } from "./look"
import { Button, Words } from "./ui"

export interface Notice {
  text: string
  failed?: boolean
}

const NoticeContext = createContext<Notice | null>(null)
const SayContext = createContext<(notice: Notice | null) => void>(() => {})
/** Says something right above the stone, where it moves nothing. Null takes it away. */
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
    <View style={styles.place} pointerEvents="box-none" accessibilityLiveRegion="polite">
      {notice && (
        <View style={styles.notice}>
          <Words style={styles.text}>{notice.text}</Words>
          {notice.failed && (
            <Button style={styles.button} onPress={() => say(null)}>
              Close
            </Button>
          )}
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  place: { position: "absolute", right: 6, bottom: 6, left: 6 },
  notice: {
    minHeight: 56,
    paddingLeft: 20,
    paddingRight: 20,
    borderRadius: 28,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.raised,
    flexDirection: "row",
    alignItems: "center",
    gap: 20,
  },
  text: { flex: 1, paddingVertical: 12 },
  button: { marginHorizontal: 0 },
})
