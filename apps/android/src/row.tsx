import type { IconName } from "@sooth/client/icons"
import { useEffect, useRef, type ReactNode } from "react"
import { AccessibilityInfo, Animated, Easing, StyleSheet, View, type PressableProps } from "react-native"
import { Icon } from "./icon"
import { colors } from "./look"
import { Mark } from "./mark"
import { Press, Words } from "./ui"

/** One thing to press, with how it is now at its end. */
export function Row({
  icon,
  name,
  about,
  value,
  danger = false,
  children,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  icon: IconName
  name: string
  /** What someone should know before they press it. */
  about?: string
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
        {about && (
          <Words size="small" voice="firm" color="quiet" style={styles.about}>
            {about}
          </Words>
        )}
      </View>
      {children}
    </Press>
  )
}

const MOVE = { duration: 240, easing: Easing.bezier(0.3, 0, 0.2, 1), useNativeDriver: true }

/** On or off, by a press anywhere on it. */
export function ToggleRow(props: {
  icon: IconName
  name: string
  about?: string
  on: boolean
  change: (on: boolean) => void
}) {
  const { on, change, ...row } = props
  const place = useRef(new Animated.Value(on ? 1 : 0)).current
  useEffect(() => {
    const toValue = on ? 1 : 0
    // React Native animates also when the system's "remove animations" is on.
    void AccessibilityInfo.isReduceMotionEnabled().then((still) =>
      still ? place.setValue(toValue) : Animated.timing(place, { ...MOVE, toValue }).start(),
    )
  }, [on])
  return (
    <Row {...row} onPress={() => change(!on)} accessibilityRole="switch" accessibilityState={{ checked: on }}>
      <View style={styles.switch}>
        <Animated.View
          style={{
            opacity: place.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
            transform: [{ translateX: place.interpolate({ inputRange: [0, 1], outputRange: [0, 22] }) }],
          }}
        >
          <Mark size={24} />
        </Animated.View>
      </View>
    </Row>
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
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  // With large text the value goes under the name.
  words: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16 },
  value: { flexGrow: 1, flexShrink: 1, textAlign: "right" },
  about: { width: "100%" },
  switch: { width: 54, height: 32, borderRadius: 16, padding: 3, backgroundColor: colors.edge },
  under: { marginLeft: 48, marginRight: 14, paddingBottom: 8 },
  // The ground shows between them.
  group: { borderBottomWidth: 6, borderColor: colors.ground, paddingVertical: 2 },
})
