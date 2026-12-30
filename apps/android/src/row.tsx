import type { IconName } from "@sooth/client/icons"
import type { ReactNode } from "react"
import { StyleSheet, View, type PressableProps } from "react-native"
import { Icon } from "./icon"
import { colors } from "./look"
import { Press, Words } from "./ui"

/** One thing to press, with how it is now at its end. */
export function Row({
  icon,
  name,
  value,
  danger = false,
  children,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  icon: IconName
  name: string
  value?: string | null
  danger?: boolean
  /** At its end, instead of a value. */
  children?: ReactNode
}) {
  return (
    <Press accessibilityRole="button" {...props} style={styles.row}>
      <Icon name={icon} color="voice" size={20} />
      <View style={styles.words}>
        <Words color={danger ? "danger" : "ink"}>{name}</Words>
        {!!value && (
          <Words size="small" voice="firm" color="quiet" numberOfLines={1} style={styles.value}>
            {value}
          </Words>
        )}
      </View>
      {children}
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
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 48, paddingHorizontal: 14, paddingVertical: 6 },
  // With large text the value goes under the name.
  words: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16 },
  value: { flexGrow: 1, flexShrink: 1, textAlign: "right" },
  under: { marginLeft: 48, marginRight: 14, paddingBottom: 8 },
  // The ground shows between them.
  group: { borderBottomWidth: 6, borderColor: colors.ground, paddingVertical: 2 },
})
