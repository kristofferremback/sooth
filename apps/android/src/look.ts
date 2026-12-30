import { createContext, useContext } from "react"
import { StyleSheet, useWindowDimensions } from "react-native"

/** The values of apps/web/src/tokens.css. */
export const colors = {
  ground: "#05070b",
  /** What someone can press or type in. */
  raised: "#1a2334",
  hollow: "#0c1220",
  edge: "#2b3549",
  ink: "#e6e9ef",
  quiet: "#8f99ac",
  struck: "#8f99ac",
  voice: "#7fa2e8",
  danger: "#ff9a8f",
  onDanger: "#2b0c08",
  /** The one thing to do. */
  primary: "#a9c2f5",
  onPrimary: "#0c1a35",
}

export type Color = keyof typeof colors

/** The same roles on the stone, which is too light for some of the colours. */
export const onStone: typeof colors = {
  ...colors,
  raised: "#152a50",
  hollow: "#0a1530",
  edge: "#5871a3",
  ink: "#f4f7fc",
  quiet: "#a7b7d8",
  struck: "#8ea3cf",
  voice: "#a9c2f5",
}

const ColorsContext = createContext(colors)
export const ColorsProvider = ColorsContext.Provider
export const useColors = () => useContext(ColorsContext)

/** The narrowest text at which the stone goes next to the list. */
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
  title: { fontSize: 26, lineHeight: 33 },
  /** What the stone holds. */
  held: { fontSize: 23, lineHeight: 29 },
  /** The same when there is much of it. */
  reading: { fontSize: 19, lineHeight: 25 },
  ui: { fontSize: 16, lineHeight: 22 },
  said: { fontSize: 15, lineHeight: 20 },
  small: { fontSize: 13, lineHeight: 18 },
})
