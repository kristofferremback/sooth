import type { IconName } from "@sooth/client/icons"
import { Image } from "react-native"
import { useColors, type Color } from "./look"

/** "pinned" is the pin filled in, which the web does with CSS. */
export type AndroidIcon = IconName | "pinned"

export function Icon({ name, color = "quiet", size = 24 }: { name: AndroidIcon; color?: Color; size?: number }) {
  const colors = useColors()
  const style = { width: size, height: size }
  // Android finds it in res/drawable. Left to itself it fades in after everything around it.
  return <Image source={{ uri: `ic_${name}` }} fadeDuration={0} tintColor={colors[color]} style={style} />
}
