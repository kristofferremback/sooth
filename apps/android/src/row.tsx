import type { IconName } from "@sooth/client/icons"
import type { ReactNode } from "react"
import { Animated, Easing, Image, StyleSheet, View, type PressableProps } from "react-native"
import { Icon } from "./icon"
import { colors } from "./look"
import { MAY_MOVE, pebble, Press, useAnimated, Words } from "./ui"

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
    <Press accessibilityRole="button" pressRetentionOffset={MAY_MOVE} {...props} style={styles.row}>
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

/** On or off, by a press anywhere on it. It smiles while it is on. */
export function ToggleRow(props: {
  icon: IconName
  name: string
  about?: string
  on: boolean
  change: (on: boolean) => void
  disabled?: boolean
}) {
  const { on, change, disabled, ...row } = props
  const place = useAnimated(on ? 1 : 0, MOVE)
  return (
    <Row
      {...row}
      disabled={disabled}
      onPress={() => change(!on)}
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled }}
    >
      <View style={styles.switch}>
        <Animated.View
          style={{ transform: [{ translateX: place.interpolate({ inputRange: [0, 1], outputRange: [0, 25] }) }] }}
        >
          <View style={styles.knob} />
          <Animated.View style={[styles.knob, styles.on, { opacity: place }]}>
            <Image source={{ uri: "smile" }} fadeDuration={0} tintColor={colors.onPrimary} style={styles.smile} />
          </Animated.View>
        </Animated.View>
      </View>
    </Row>
  )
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
  switch: { width: 56, height: 32, padding: 4, backgroundColor: colors.hollow, ...pebble(17, 14) },
  knob: { width: 23, height: 24, backgroundColor: "#4a566c", ...pebble(13, 10) },
  on: { position: "absolute", backgroundColor: colors.primary },
  smile: { width: 23, height: 24 },
})
