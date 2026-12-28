import { StyleSheet, useWindowDimensions } from "react-native"

/** The values of apps/web/src/tokens.css. */
export const colors = {
  ground: "#07090d",
  lifted: "#121722",
  edge: "#2b3549",
  ink: "#e6e9ef",
  quiet: "#8f99ac",
  stone: "#1e3766",
  onStone: "#f4f7fc",
  danger: "#ff9a8f",
}

export type Color = keyof typeof colors

/** The narrowest text at which labels and times get a column of their own, as on the web. */
const WIDE = 640

export function useWide(): boolean {
  const { width, fontScale } = useWindowDimensions()
  return width / fontScale >= WIDE
}

/** Weights and slants that res/font has. */
export const voices = StyleSheet.create({
  plain: { fontFamily: "Commissioner", fontWeight: "400" },
  strong: { fontFamily: "Commissioner", fontWeight: "600" },
  said: { fontFamily: "Commissioner", fontWeight: "300", fontStyle: "italic" },
  written: { fontFamily: "Commissioner Written", fontWeight: "500" },
  heading: { fontFamily: "Commissioner Written", fontWeight: "700" },
})

export const sizes = StyleSheet.create({
  welcome: { fontSize: 36, lineHeight: 43, letterSpacing: -0.4 },
  latest: { fontSize: 26, lineHeight: 32, letterSpacing: -0.3 },
  latestWide: { fontSize: 34, lineHeight: 42, letterSpacing: -0.4 },
  title: { fontSize: 28, lineHeight: 35 },
  heading: { fontSize: 22, lineHeight: 28 },
  reading: { fontSize: 21, lineHeight: 31 },
  take: { fontSize: 18, lineHeight: 26 },
  ui: { fontSize: 17, lineHeight: 25 },
  small: { fontSize: 15, lineHeight: 22 },
})
