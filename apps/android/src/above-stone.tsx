import type { ReactNode } from "react"
import { StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native"
import { colors, ColorsProvider, onStone, STONE, useWide } from "./look"
import { NoticePlace } from "./notice"
import { BehindStatusBar, useInsets } from "./ui"

/**
 * What there is to see, and under it the stone with what there is to do. On a wide screen it is on the right, and its
 * place stays empty when it is null.
 */
export function AboveStone({ stone, children }: { stone?: ReactNode; children: ReactNode }) {
  const wide = useWide()
  const { right, bottom, left } = useInsets()
  const { height } = useWindowDimensions()
  return (
    <View
      style={[
        styles.pair,
        wide && styles.beside,
        { marginRight: right + 6, marginBottom: bottom, marginLeft: left + 6 },
      ]}
    >
      <View style={[styles.sheet, wide && stone !== undefined && styles.narrow]}>
        {children}
        <BehindStatusBar color={colors.sheet} />
        <NoticePlace />
      </View>
      {stone && <Stone style={wide ? styles.right : { maxHeight: height / 2 }}>{stone}</Stone>}
    </View>
  )
}

/** Something to read and to do on the stone, in its colours. What is in it stays the same when the stone goes away. */
export function Stone(props: { off?: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const { off, style, children } = props
  return (
    <ColorsProvider value={off ? colors : onStone}>
      <View collapsable={false} style={!off && [styles.stone, style]}>
        {children}
      </View>
    </ColorsProvider>
  )
}

const styles = StyleSheet.create({
  pair: { flex: 1, gap: 6 },
  beside: { flexDirection: "row" },
  sheet: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: colors.sheet,
    borderBottomLeftRadius: 26,
    borderBottomRightRadius: 26,
  },
  narrow: { maxWidth: 420 },
  // Rounder above, as the mark is.
  stone: {
    paddingTop: 16,
    paddingHorizontal: 20,
    paddingBottom: 6,
    borderTopLeftRadius: 40,
    borderTopRightRadius: 40,
    borderBottomLeftRadius: 32,
    borderBottomRightRadius: 32,
    backgroundColor: STONE,
  },
  right: { flex: 1, alignSelf: "flex-end", maxHeight: "90%" },
})
