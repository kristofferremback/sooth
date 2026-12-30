import { useEffect, useRef } from "react"
import { StoneMotion, UNIT } from "./stone-motion"

/** The width of the mark's drawing, in its own units. */
const WIDTH = 92
/** Around the mark, as a part of its size, for a stone that leans, stretches or hops. */
const ROOM = 0.2

/** The mark while Sooth is at work: it chews, and has a tick for a mouth once something was written. */
export function Stone({ expression, size }: { expression: "chewing" | "written"; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const motion = useRef<StoneMotion>(null)
  const side = size * (1 + 2 * ROOM)
  useEffect(() => {
    const stone = (motion.current ??= new StoneMotion())
    stone.express(expression)
    const element = canvas.current!
    const context = element.getContext("2d")!
    const style = getComputedStyle(element)
    const colors = {
      edge: "transparent",
      stone: style.getPropertyValue("--stone"),
      onStone: style.getPropertyValue("--on-stone"),
    }
    let frame = 0
    const draw = (now: number) => {
      const goesOn = stone.step(now)
      const pixels = side * devicePixelRatio
      // This also clears it.
      element.width = element.height = pixels
      context.translate(pixels / 2, pixels / 2)
      const scale = (size / WIDTH / UNIT) * devicePixelRatio
      context.scale(scale, scale)
      stone.draw(context, colors)
      if (goesOn) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [expression, size])
  return (
    <canvas
      ref={canvas}
      className="mark"
      style={{ width: side, height: side, margin: -size * ROOM }}
      aria-hidden="true"
    />
  )
}
