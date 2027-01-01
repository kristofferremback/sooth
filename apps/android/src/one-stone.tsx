import { DOCK } from "@sooth/client/one-stone"
import {
  createContext,
  use,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import {
  AccessibilityInfo,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type FlatListProps,
  type HostInstance,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from "react-native"
import Cell from "./CellNativeComponent"
import { AFTER_ALL, BEFORE_ALL, Director, nameOf, type Host } from "./director"
import { BESIDE, INSIDE, sideOf, type Place } from "./flight"
import { ColorsProvider, onStone, useWide } from "./look"
import NativeSooth from "./NativeSooth"
import StageView, { type NativeFlight } from "./StageNativeComponent"
import { useInsets } from "./ui"

const DirectorContext = createContext<Director | null>(null)
const useDirector = () => useContext(DirectorContext)!
const AwayContext = createContext(false)
/** How far down what the stone holds is, when that is beside the list. */
const DownContext = createContext(0)
/** The stone has left the dock. */
export const useAway = () => useContext(AwayContext)

/** What the lists go on under, at the bottom of the screen: the dock, on a phone that isn't on its side. */
export function useUnder(): number {
  const wide = useWide()
  const { bottom } = useInsets()
  return bottom + (wide ? 8 : DOCK.height)
}

/** The rail that a wide screen has instead of the dock. */
export const RAIL = 72

/** How wide the stone is when it is beside the list. */
export function useColumns() {
  const isWide = useWide()
  const window = useWindowDimensions()
  const { left, right } = useInsets()
  const room = window.width - left - right - RAIL
  return { isWide, width: Math.min(780, Math.round(room * 0.52) - 14) }
}

/** The one stone, and everything that it moves past. */
export function Stage({ children }: { children: ReactNode }) {
  const { top } = useInsets()
  const bottom = useUnder()
  const [director] = useState(() => new Director(NativeSooth.getFlightMoment))
  const [tick, setTick] = useState(0)
  const [shown, setShown] = useState<{ flight?: NativeFlight; down: number; expression: string; away: boolean }>({
    down: 0,
    expression: "rest",
    away: false,
  })
  director.changed = () => setTick((tick) => tick + 1)
  useLayoutEffect(() => {
    if (!tick) return
    const next = director.next(top + 8, bottom)
    if (next) setShown({ ...next, expression: director.expression, away: director.isAway })
  }, [tick])
  // Which moves everything, and tells nothing in it.
  useLayoutEffect(() => director.changed(), [top, bottom])
  useEffect(() => {
    const set = (still: boolean) => (director.still = still)
    void AccessibilityInfo.isReduceMotionEnabled().then(set)
    const changes = AccessibilityInfo.addEventListener("reduceMotionChanged", set)
    return () => changes.remove()
  }, [])
  return (
    <DirectorContext value={director}>
      <StageView
        ref={director.stageRef}
        style={styles.fill}
        flight={shown.flight}
        expression={shown.expression}
        onTouchStart={({ nativeEvent }) => (director.tapX = nativeEvent.pageX)}
        onLayout={director.changed}
      >
        <AwayContext value={shown.away}>
          <DownContext value={shown.down}>{children}</DownContext>
        </AwayContext>
      </StageView>
    </DirectorContext>
  )
}

interface PlaceProps {
  kind: Place["kind"]
  id?: string
  order?: number
  /** It is busy with something. */
  chews?: boolean
  seat?: number
  right?: number
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}

/** Where the stone is while this is on the screen and nothing later is. */
export function StonePlace({ kind, id = kind, order = 0, chews = false, seat = 0, right = 0, ...props }: PlaceProps) {
  const director = useDirector()
  const element = useRef<HostInstance>(null)
  const content = useRef<HostInstance>(null)
  const host = useRef<Host | null>(null)
  const { style, children } = props
  useLayoutEffect(() => {
    const entered = { id, kind, element: element.current!, content: content.current, order, chews, seat, right }
    host.current = entered
    director.enter(entered)
    return () => director.leave(entered)
  }, [kind, id])
  useLayoutEffect(() => {
    Object.assign(host.current!, { order, chews, seat, right })
    director.changed()
  }, [order, chews, seat, right])
  return (
    <Cell
      ref={element}
      name={nameOf({ kind, id })}
      dock={kind === "dock"}
      style={style}
      pointerEvents="box-none"
      onLayout={() => director.check()}
    >
      {kind === "beside" ? (
        <Lowered ref={content} onLayout={() => director.check()}>
          {children}
        </Lowered>
      ) : (
        children
      )}
    </Cell>
  )
}

/** React has to know where this is, or a finger that moves a little on a button in it seems to have left that. */
const Lowered = (props: ViewProps & { ref: RefObject<HostInstance | null> }) => (
  <View {...props} collapsable={false} style={{ top: use(DownContext) }} />
)

/** Where its mouth is in what it holds. Whatever renders this again may have changed how much room that needs. */
export function Spot({ width }: { width: number }) {
  const director = useDirector()
  const element = useRef<HostInstance>(null)
  useLayoutEffect(() => {
    const spot = element.current!
    director.spots.add(spot)
    return () => void director.spots.delete(spot)
  }, [])
  useLayoutEffect(() => director.check())
  return <View ref={element} collapsable={false} style={{ width, height: 8 }} />
}

/** The stone chews on it when it has nothing else to do. */
export function Loading() {
  const director = useDirector()
  useLayoutEffect(() => {
    const waits = {}
    director.awaited.add(waits)
    director.changed()
    return () => {
      director.awaited.delete(waits)
      director.changed()
    }
  }, [])
  return <View style={styles.loading} accessible accessibilityLabel="Loading" accessibilityLiveRegion="polite" />
}

const CloseContext = createContext<(() => void) | undefined>(undefined)

/** A shortcut for the finger, which the mouth has a button for. Holding selects. */
const Closes = ({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) => (
  <Pressable accessible={false} onPress={use(CloseContext)} onLongPress={() => {}} style={style}>
    {children}
  </Pressable>
)

/** How tall the foot is that comes after what scrolls, with the room over it. The foot tells. */
const UnderContext = createContext(0)
export const SetUnderContext = createContext<(height: number) => void>(() => {})

/** What the stone holds in a list or beside it, in its colours. */
export function Held(props: {
  id: string
  /** In the list. On a wide screen it is beside that. */
  order: number
  chews?: boolean
  /** It ends with buttons, which stay where they are when the rest has to scroll. */
  foot: boolean
  close?: () => void
  children: ReactNode
}) {
  const { id, order, chews, foot, close, children } = props
  const { width, isWide } = useColumns()
  const side = sideOf(width)
  const [under, setUnder] = useState(0)
  return (
    <ColorsProvider value={onStone}>
      <StonePlace
        kind={isWide ? "beside" : "row"}
        id={id}
        order={order}
        chews={chews}
        style={isWide && [styles.beside, { width }]}
      >
        <CloseContext value={close}>
          <Closes
            style={
              isWide
                ? { paddingHorizontal: side, paddingBottom: foot ? 0 : INSIDE.bottom - BESIDE.bottom }
                : [styles.inside, { paddingBottom: foot ? INSIDE.foot : INSIDE.bottom }]
            }
          >
            <SetUnderContext value={setUnder}>
              <UnderContext value={foot ? under : 0}>{foot ? children : <Tall>{children}</Tall>}</UnderContext>
            </SetUnderContext>
          </Closes>
        </CloseContext>
      </StonePlace>
    </ColorsProvider>
  )
}

/** How tall the column beside the list is: less than the screen while there is a keyboard. */
const RoomContext = createContext<number | null>(null)
const LEAST = 96

/** The stone grows with what it holds, until it is as tall as a wide screen. */
export function Tall({ children }: { children: ReactNode }) {
  const under = use(UnderContext)
  const director = useDirector()
  const wide = useWide()
  const { height } = useWindowDimensions()
  const { top, bottom } = useInsets()
  const column = use(RoomContext) ?? height - top - bottom
  if (!wide) return children
  const room = Math.max(LEAST, column - 2 * BESIDE.edge - BESIDE.top - INSIDE.bottom - under)
  return (
    <ScrollView
      style={[styles.tall, { maxHeight: room }]}
      contentContainerStyle={styles.inTall}
      persistentScrollbar
      keyboardShouldPersistTaps="handled"
      onScroll={() => director.check()}
    >
      {/* Once something around the scroll view has the finger, that no longer scrolls. */}
      <Closes>{children}</Closes>
    </ScrollView>
  )
}

/** What the stone holds over the list, wherever that is. */
export function Holds({ id, style, children }: { id: string; style: StyleProp<ViewStyle>; children: ReactNode }) {
  return (
    <ColorsProvider value={onStone}>
      <StonePlace kind="row" id={id} order={AFTER_ALL} style={style}>
        {children}
      </StonePlace>
    </ColorsProvider>
  )
}

/**
 * A list, and on a wide screen the stone to its right: it holds what is open, or rests there. In the list it only needs
 * to know what that is.
 */
export function Columns({ children, held }: { children: ReactNode; held: ReactNode }) {
  const { isWide, width } = useColumns()
  const { top, bottom } = useInsets()
  const [room, setRoom] = useState<number | null>(null)
  // The list stays the same one when the phone is turned.
  return (
    <View style={[styles.fill, isWide && styles.columns]}>
      {children}
      {isWide && (
        <View
          style={{ width: width + 14, marginTop: top, marginBottom: bottom }}
          onLayout={({ nativeEvent }) => setRoom(nativeEvent.layout.height)}
        >
          <StonePlace kind="rest" style={StyleSheet.absoluteFill} />
          <RoomContext value={room}>{held}</RoomContext>
        </View>
      )}
    </View>
  )
}

const ListCell = ({ index, ...props }: ViewProps & { index: number }) => <Cell {...props} order={index} />

/** Rows, and the stone over the one that is open. */
export function StoneList<T extends { id: string }>(
  props: Omit<FlatListProps<T>, "data" | "renderItem" | "ListHeaderComponent" | "ListFooterComponent"> & {
    items: readonly T[]
    openId: string | null
    /** On the screen, and not only kept. */
    visible?: boolean
    renderAbove?: (item: T, index: number) => ReactNode
    renderRow: (item: T, press: () => void) => ReactNode
    /** The open one. */
    renderHeld: (item: T, order: number) => ReactNode
    press: (id: string) => void
    header: ReactNode
    footer: ReactNode
    /** Short lists are at the bottom, under the thumb. */
    low?: boolean
  },
) {
  const {
    items,
    openId,
    visible = true,
    renderAbove,
    renderRow,
    renderHeld,
    press,
    header,
    footer,
    low,
    ...list
  } = props
  const director = useDirector()
  const wide = useWide()
  const { top: statusBar } = useInsets()
  const under = useUnder()
  const [view, top, end] = [useRef<HostInstance>(null), useRef<HostInstance>(null), useRef<HostInstance>(null)]
  useLayoutEffect(() => {
    if (!visible) return
    const list = { view: view.current!, header: top.current!, footer: end.current! }
    director.list = list
    return () => {
      if (director.list === list) director.list = null
    }
  }, [visible])
  const tap = (id: string) => {
    director.press(id)
    press(id)
  }
  return (
    <View ref={view} collapsable={false} style={styles.fill}>
      <FlatList
        {...list}
        data={items}
        extraData={[openId, list.extraData]}
        keyExtractor={({ id }) => id}
        CellRendererComponent={ListCell}
        removeClippedSubviews={false}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item, index }) => {
          const isOpen = item.id === openId
          return (
            <>
              {renderAbove?.(item, index)}
              <View>
                <RowPlace id={item.id} order={index} covered={isOpen && !wide}>
                  {renderRow(item, () => tap(item.id))}
                </RowPlace>
                {isOpen && !wide && renderHeld(item, index)}
              </View>
            </>
          )
        }}
        ListHeaderComponent={
          <Cell ref={top} order={BEFORE_ALL} style={{ paddingTop: statusBar + 8 }}>
            {header}
          </Cell>
        }
        ListHeaderComponentStyle={low && styles.pushes}
        ListFooterComponent={
          <Cell ref={end} order={AFTER_ALL} style={{ paddingBottom: under }}>
            {footer}
          </Cell>
        }
      />
    </View>
  )
}

/** A row, which the stone lies on when it is open. */
function RowPlace({
  id,
  order,
  covered,
  children,
}: {
  id: string
  order: number
  covered: boolean
  children: ReactNode
}) {
  const director = useDirector()
  const element = useRef<HostInstance>(null)
  useLayoutEffect(() => {
    const row = { element: element.current!, order }
    director.rows.set(id, row)
    return () => {
      if (director.rows.get(id) === row) director.rows.delete(id)
    }
  }, [id, order])
  return (
    <Cell
      ref={element}
      covered={covered}
      style={covered && styles.covered}
      pointerEvents={covered ? "none" : "auto"}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
    >
      {children}
    </Cell>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  columns: { flexDirection: "row" },
  beside: { position: "absolute", top: 0, bottom: 0, left: 4 },
  loading: { minHeight: 48 },
  list: { flexGrow: 1, paddingHorizontal: 6 },
  pushes: { flexGrow: 1 },
  // Room for what is wider than the text.
  tall: { flexGrow: 0, marginHorizontal: -20 },
  inTall: { paddingHorizontal: 20 },
  covered: { position: "absolute", top: 0, right: 0, left: 0 },
  inside: { paddingHorizontal: INSIDE.x, paddingTop: INSIDE.top },
})
