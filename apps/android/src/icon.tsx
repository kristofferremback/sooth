import type { IconName } from "@sooth/client/icons"
import { Image } from "react-native"
import { useColors, type Color } from "./look"

export function Icon({ name, color = "quiet", size = 24 }: { name: IconName; color?: Color; size?: number }) {
  const colors = useColors()
  // Android finds it in res/drawable.
  return <Image source={{ uri: `ic_${name}` }} tintColor={colors[color]} style={{ width: size, height: size }} />
}
