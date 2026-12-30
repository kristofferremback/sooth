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
  voice: "#7fa2e8",
  danger: "#ff9a8f",
}

export type Color = keyof typeof colors

/** The narrowest text at which labels and times get a column of their own, as on the web. */
const WIDE = 640

export function useWide(): boolean {
  const { width, fontScale } = useWindowDimensions()
  return width / fontScale >= WIDE
}

/** Weights and slants that res/font has. Nothing is bolder than `firm`. */
export const voices = StyleSheet.create({
  plain: { fontFamily: "Commissioner", fontWeight: "300" },
  firm: { fontFamily: "Commissioner", fontWeight: "400" },
  said: { fontFamily: "Commissioner", fontWeight: "300", fontStyle: "italic" },
  written: { fontFamily: "Commissioner Written", fontWeight: "300" },
})

export const sizes = StyleSheet.create({
  welcome: { fontSize: 36, lineHeight: 44, letterSpacing: -0.4 },
  latest: { fontSize: 27, lineHeight: 37, letterSpacing: -0.2 },
  latestWide: { fontSize: 34, lineHeight: 45, letterSpacing: -0.4 },
  title: { fontSize: 28, lineHeight: 36 },
  word: { fontSize: 22, lineHeight: 30 },
  reading: { fontSize: 20, lineHeight: 30 },
  take: { fontSize: 18, lineHeight: 27 },
  ui: { fontSize: 17, lineHeight: 25 },
  small: { fontSize: 14, lineHeight: 20 },
})
