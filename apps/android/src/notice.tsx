import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { colors } from "./look"
import { Button, useInsets, Words } from "./ui"

export interface Notice {
  text: string
  failed?: boolean
  undo?: () => void
}

const NoticeContext = createContext<(notice: Notice | null) => void>(() => {})
/** Says something at the bottom of the screen, where it moves nothing. Null takes it away. */
export const useNotice = () => useContext(NoticeContext)

/** A notice is about what is on `screen`, and would cover something on the next one. */
export function NoticeProvider({ screen, children }: { screen: string; children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null)
  useEffect(() => setNotice(null), [screen])
  useEffect(() => {
    // Failures stay until something else happens.
    if (!notice || notice.failed) return
    const timer = setTimeout(() => setNotice(null), notice.undo ? 10_000 : 3_000)
    return () => clearTimeout(timer)
  }, [notice])
  const { bottom, left, right } = useInsets()
  return (
    <NoticeContext value={setNotice}>
      {children}
      {/* It is always there, because TalkBack only reads what changes in a region that it knows. */}
      <View
        style={[styles.place, { bottom: bottom + 12, left: left + 12, right: right + 12 }]}
        pointerEvents="box-none"
        accessibilityLiveRegion="polite"
      >
        {notice && (
          <View style={styles.notice}>
            <Words style={styles.text}>{notice.text}</Words>
            {(notice.undo || notice.failed) && (
              <Button
                style={styles.button}
                onPress={() => {
                  setNotice(null)
                  notice.undo?.()
                }}
              >
                {notice.undo ? "Undo" : "Close"}
              </Button>
            )}
          </View>
        )}
      </View>
    </NoticeContext>
  )
}

const styles = StyleSheet.create({
  place: { position: "absolute" },
  notice: {
    minHeight: 56,
    paddingLeft: 20,
    paddingRight: 20,
    borderRadius: 28,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.lifted,
    flexDirection: "row",
    alignItems: "center",
    gap: 20,
  },
  text: { flex: 1, paddingVertical: 12 },
  button: { marginHorizontal: 0 },
})
