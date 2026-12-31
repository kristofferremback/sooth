import type { IconName } from "@sooth/client/icons"
import { Image } from "react-native"
import { useColors, type Color } from "./look"

/** "pinned" is the pin filled in, which the web does with CSS. */
export type AndroidIcon = IconName | "pinned"

export function Icon({ name, color = "quiet", size = 24 }: { name: AndroidIcon; color?: Color; size?: number }) {
  const colors = useColors()
  // Android finds it in res/drawable.
  return <Image source={{ uri: `ic_${name}` }} tintColor={colors[color]} style={{ width: size, height: size }} />
}
