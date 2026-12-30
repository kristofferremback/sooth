import type { IconName } from "@sooth/client/icons"
import type { ReactNode } from "react"
import { StyleSheet, View, type PressableProps } from "react-native"
import { Icon } from "./icon"
import { Press, Words } from "./ui"

/** One thing to press, with how it is now at its end. */
export function Row({
  icon,
  name,
  value,
  danger = false,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  icon: IconName
  name: string
  value?: string | null
  danger?: boolean
}) {
  return (
    <Press accessibilityRole="button" {...props} style={styles.row}>
      <Icon name={icon} />
      <View style={styles.words}>
        <Words color={danger ? "danger" : "ink"}>{name}</Words>
        {!!value && (
          <Words size="small" voice="firm" color="quiet" numberOfLines={1} style={styles.value}>
            {value}
          </Words>
        )}
      </View>
    </Press>
  )
}

/** What a row opens, under its name. */
export function UnderRow({ children }: { children: ReactNode }) {
  return <View style={styles.under}>{children}</View>
}

/** Rows about the same. */
export function Group({ children }: { children: ReactNode }) {
  return <View style={styles.group}>{children}</View>
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 56, paddingVertical: 8 },
  // With large text the value goes under the name.
  words: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16 },
  value: { flexGrow: 1, flexShrink: 1, textAlign: "right" },
  under: { marginLeft: 40, paddingBottom: 12 },
  group: { marginBottom: 36 },
})
