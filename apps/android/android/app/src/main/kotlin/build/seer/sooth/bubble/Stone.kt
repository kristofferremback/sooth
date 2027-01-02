package build.seer.sooth.bubble

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.view.View
import android.view.animation.AnimationUtils
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin

/** The height of the stone, which all its other measures follow. */
const val STONE_DP = 48f
private const val LONG_DP = STONE_DP * 37 / 12

// The mark is drawn in the units of its SVG, with x counted from the middle of the stone.
private const val HEIGHT = 90f
private const val MIDDLE_Y = 53f
private const val BASE_Y = 98f
private const val HALF = 43f
private const val LONG_HALF = LONG_DP / STONE_DP * HEIGHT / 2

/** How far in from its ends the outline of the long stone begins to bend. */
private const val LONG_BEND = 71f

/** The whole view. What the stone leaves of it is room for the rim, and a little more to touch. */
private const val VIEW = 105f
private const val INSET = VIEW / 2 - HALF
private const val LONG_INSET = 4f
private const val DP = STONE_DP / HEIGHT

const val STONE_VIEW_DP = VIEW * DP
const val LONG_VIEW_DP = 2 * (LONG_HALF + LONG_INSET) * DP

/** How much longer the long stone is. */
const val GROWTH_DP = 2 * (LONG_HALF - HALF) * DP

/** From the edges of the views to the stone in them. */
const val STONE_TOP_DP = (VIEW - HEIGHT) / 2 * DP
const val LONG_INSET_DP = LONG_INSET * DP

/** How its ends bend, for what has to fit behind them. */
const val LONG_BEND_DP = LONG_BEND * DP
const val BEND_TOP_DP = 58 * DP
const val BEND_BOTTOM_DP = 32 * DP

const val RIM_DP = 1.5f
private const val MOUTH = 8f
private const val POINTS = 48

private const val LEVEL_MS = 50f
private const val MOUTH_MS = 48f

/** A few bites and a gulp. */
private const val MEAL_MS = 1_900L
private const val BITES_MS = 1_500f
private const val BITE_MS = 375f

/** When it has seen the new word, gets it, and is done being happy about it. As in apps/web/src/stone-motion.ts. */
private const val LOOKS_MS = 350L
const val GETS_MS = 1_100L
private const val HAPPY_MS = 3_400L
private const val HOPS_AGAIN_MS = GETS_MS + 340
private const val EYES_MS = 45f

/** What the stone needs above its view to stretch and hop. */
const val HEADROOM_DP = 8f

/** Where on the screen it is, from which the long stone grows towards where there is room. */
enum class Side { LEFT, MIDDLE, RIGHT }

enum class Expression { REST, LISTENING, EATING, CHEWING, WRITTEN, LEARNING }

fun mix(from: Float, to: Float, part: Float) = from + (to - from) * part

/** How much of the way to where it should be something goes in [ms] when it takes about [time] to get there. */
fun follow(ms: Long, time: Float) = 1 - exp(-ms / time)

/** Moves with some weight, and past where it should be before it comes to rest. */
private class Spring(private var at: Float, private val stiffness: Float, private val damping: Float) {
    var speed = 0f
    var goal = at
    val value: Float
        get() = at
    val moves: Boolean
        get() = abs(goal - at) > 0.001f || abs(speed) > 0.01f

    fun step(ms: Long) {
        val part = ms / 1_000f / STEPS
        repeat(STEPS) {
            speed += ((goal - at) * stiffness - speed * damping) * part
            at += speed * part
        }
    }

    fun jump() {
        at = goal
        speed = 0f
    }

    private companion object {
        const val STEPS = 4
    }
}

/** How the stone looks right now. Two views that share it look the same, so one can take the other's place. */
class StoneMotion(private val look: Look) {
    /** From 0 for the pebble to 1 for the long stone. */
    var stretch = 0f

    var side = Side.RIGHT

    /** The microphone's, from 0 to 1. */
    var level = 0f

    var expression = Expression.REST
        set(value) {
            if (field == value) return
            val ate = field == Expression.EATING || field == Expression.CHEWING
            if (value == Expression.WRITTEN && ate && look.moves) {
                hop.speed = -150f
                height.speed = 1.6f
            }
            field = value
            since = AnimationUtils.currentAnimationTimeMillis()
        }

    private val x = FloatArray(POINTS + 1)
    private val y = FloatArray(POINTS + 1)
    private val swell = FloatArray(POINTS + 1) { sin(PI * it / POINTS).coerceAtLeast(0.0).pow(0.8).toFloat() }
    private val bow = FloatArray(POINTS + 1) { sin(PI * it / POINTS).toFloat() }
    private var openness = 0f

    /** How far the lips are from the line where they meet. */
    private var gape = 0f

    /** In degrees, from the middle of the base. */
    private val lean = Spring(0f, 190f, 15f)

    /** What it gains in height it loses in width. */
    private val height = Spring(1f, 420f, 20f)
    private val hop = Spring(0f, 300f, 14f)

    /** How far its eyes are open. It only has them while it learns. */
    private val eyes = Spring(0f, 260f, 16f)

    /** From dots for eyes to arcs, and from a small mouth to a big one. */
    private var glee = 0f
    private var since = 0L
    private var steppedAt = 0L

    init {
        moveMouth(1f)
    }

    /** False when nothing will change by itself any more. */
    fun step(): Boolean {
        val now = AnimationUtils.currentAnimationTimeMillis()
        val ms = (now - steppedAt).coerceAtMost(100)
        val before = steppedAt - since
        steppedAt = now
        if (expression == Expression.LEARNING && look.moves) {
            val passed = before + 1..now - since
            if (GETS_MS in passed) hop.speed = -190f
            if (HOPS_AGAIN_MS in passed) hop.speed = -120f
        }
        val listening = expression == Expression.LISTENING
        openness += ((if (listening) level else 0f) - openness) * follow(ms, LEVEL_MS)
        val away = moveMouth(if (look.moves) follow(ms, MOUTH_MS) else 1f) + moveEyes(ms)
        moveBody(ms)
        val still = expression == Expression.REST || expression == Expression.WRITTEN || lesson == Lesson.OVER ||
            !look.moves && !listening
        return !still || away > 0.05f || openness > 0.005f || lean.moves || height.moves || hop.moves
    }

    private enum class Lesson { SEES, LOOKS, HAPPY, OVER }

    /** How far it is with it. */
    private val lesson: Lesson?
        get() {
            if (expression != Expression.LEARNING) return null
            if (!look.moves) return Lesson.HAPPY
            val ms = steppedAt - since
            return when {
                ms < LOOKS_MS -> Lesson.SEES
                ms < GETS_MS -> Lesson.LOOKS
                ms < HAPPY_MS -> Lesson.HAPPY
                else -> Lesson.OVER
            }
        }

    /** Returns how far they still have to go. */
    private fun moveEyes(ms: Long): Float {
        val lesson = lesson
        eyes.goal = if (lesson == null || lesson == Lesson.OVER) 0f else 1f
        val happy = if (lesson == Lesson.HAPPY) 1f else 0f
        if (look.moves) eyes.step(ms) else eyes.jump()
        // They stay happy until they are gone.
        if (happy > 0 || eyes.value < 0.05f) glee += (happy - glee) * if (look.moves) follow(ms, EYES_MS) else 1f
        return if (eyes.moves) 1f else abs(happy - glee)
    }

    /** From 0 to 1 and back at the end of a meal. */
    private fun gulp(): Float {
        val late = (steppedAt - since) % MEAL_MS - BITES_MS
        return if (late < 0) 0f else sin(late / (MEAL_MS - BITES_MS) * PI).toFloat()
    }

    /** Where in a bite it is, as an angle. The jaw is down at 0. */
    private fun bite() = ((steppedAt - since) % MEAL_MS / BITE_MS * 2 * PI).toFloat()

    private val chews: Boolean
        get() = expression == Expression.CHEWING && look.moves

    /** Towards the words, which are on the other side of the screen, or above it. */
    private val ahead: Int
        get() = when (side) {
            Side.LEFT -> 1
            Side.MIDDLE -> 0
            Side.RIGHT -> -1
        }

    /** To which side it chews first. */
    private val chewsTo: Int
        get() = if (side == Side.RIGHT) -1 else 1

    private fun moveBody(ms: Long) {
        lean.goal = 0f
        height.goal = 1f
        if (expression == Expression.EATING) {
            lean.goal = 7f * ahead
            height.goal = 1.05f
        } else if (lesson == Lesson.LOOKS) {
            lean.goal = 7f * ahead
            height.goal = 1.07f
        } else if (chews) {
            val gulp = gulp()
            if (gulp > 0) {
                height.goal = 1 + 0.1f * gulp
            } else {
                lean.goal = -2.5f * chewsTo * sin(bite())
                height.goal = 0.97f + 0.055f * cos(bite())
            }
        }
        lean.step(ms)
        height.step(ms)
        hop.step(ms)
    }

    /** Stretches and leans what is drawn next from the middle of its base. The long stone stands still. */
    fun pose(canvas: Canvas) {
        val part = 1 - stretch
        val tall = 1 + (height.value - 1) * part
        canvas.translate(0f, BASE_Y + hop.value * part)
        canvas.rotate(lean.value * part)
        canvas.scale(2 - tall, tall)
        canvas.translate(0f, -BASE_Y)
    }

    /** Returns how far the mouth still is from where it should be. */
    private fun moveMouth(part: Float): Float {
        val smile = if (expression == Expression.LISTENING) 1 - minOf(1f, openness * 2.2f) else 1f
        val half = mix(23f, 53f, stretch)
        val ends = mix(62f, 50f, stretch)
        val depth = mix(7f, 11f, stretch) * smile
        val gulp = if (chews) gulp() else 0f
        val jaw = if (chews) cos(bite()) else 0f
        val side = if (chews) -6 * chewsTo * sin(bite()) else 0f
        val lesson = lesson
        val open = when {
            expression == Expression.EATING -> 15f
            expression == Expression.CHEWING -> if (look.moves) 0f else 9f
            lesson == Lesson.LOOKS -> 2.5f
            lesson == Lesson.HAPPY -> 9f
            else -> 0f
        }
        var away = abs(open - gape)
        gape += (open - gape) * part
        for (i in 0..POINTS) {
            val u = i / POINTS.toFloat()
            val v = 2 * u - 1
            val toX: Float
            val toY: Float
            when {
                expression == Expression.WRITTEN -> {
                    toX = if (v < 0) -6 + 13 * v else -6 + 26 * v
                    toY = if (v < 0) 75 + 13 * v else 75 - 29 * v
                }
                expression == Expression.EATING -> {
                    toX = 8f * ahead - 13 * cos(PI * u).toFloat()
                    toY = 61f
                }
                expression == Expression.CHEWING && !look.moves -> {
                    toX = 13 * v
                    toY = 62f
                }
                chews && gulp > 0 -> {
                    toX = 13 * v
                    toY = 62 - 7 * gulp + 4 * (1 - v * v)
                }
                chews -> {
                    toX = side + v * (15 - 2 * jaw)
                    toY = 63 - 3 * jaw + 6.5f * jaw * (1 - v * v)
                }
                lesson == Lesson.LOOKS -> {
                    toX = 6f * ahead + 7 * v
                    toY = 65f
                }
                // Its upper lip is straight.
                lesson == Lesson.HAPPY -> {
                    toX = 19 * v
                    toY = 60 + 9 * sin(PI * u).toFloat()
                }
                else -> {
                    toX = v * half
                    toY = ends + (1 - v * v) * depth
                }
            }
            away = maxOf(away, abs(toX - x[i]), abs(toY - y[i]))
            x[i] += (toX - x[i]) * part
            y[i] += (toY - y[i]) * part
        }
        return away
    }

    val lineWidth: Float
        get() = mix(MOUTH, 6f, glee)

    /** The inside of the mouth is dark while it laughs. */
    val laughs: Boolean
        get() = lesson != null && gape > 1

    /** Two dots, which become ^^ when it gets it. */
    fun drawEyes(canvas: Canvas, path: Path, line: Paint, fill: Paint) {
        val open = eyes.value * (1 - stretch)
        if (open < 0.05f) return
        val happy = 2 * glee - 1
        path.rewind()
        for (side in intArrayOf(-1, 1)) {
            val x = 14 * side + lean.value * 0.9f
            if (happy > 0) {
                for (i in -10..10) {
                    val v = i / 10f
                    val toX = x + 7.5f * open * v
                    val toY = 37 + 8 * happy * open * v * v
                    if (i == -10) path.moveTo(toX, toY) else path.lineTo(toX, toY)
                }
            } else {
                val looks = if (lesson == Lesson.LOOKS) 1.2f else 1f
                val height = 6.6f * open * looks * maxOf(0.3f, -happy)
                canvas.drawOval(x - 5.2f * open, 41 - height, x + 5.2f * open, 41 + height, fill)
            }
        }
        line.strokeWidth = 6 * minOf(1f, open)
        canvas.drawPath(path, line)
    }

    fun shapeMouth(path: Path) {
        val ms = if (look.moves) (steppedAt - since).toFloat() else 0f
        path.rewind()
        for (i in 0..POINTS) {
            val u = i / POINTS.toFloat()
            val wave = 24 * sin(u * 19 - ms / 85) + 8 * sin(u * 31 + ms / 60)
            val at = y[i] + wave * swell[i] * openness * stretch + gape * bow[i]
            if (i == 0) path.moveTo(x[i], at) else path.lineTo(x[i], at)
        }
        if (gape < 0.05f) return
        for (i in POINTS - 1 downTo 1) path.lineTo(x[i], y[i] - gape * bow[i])
        path.close()
    }
}

/**
 * The pebble with its mouth, which can grow long. As a view it is as high as [STONE_VIEW_DP], or in that proportion.
 * It draws outside of the view when it leans, stretches or hops.
 */
@SuppressLint("ViewConstructor")
class Stone(context: Context, private val look: Look, val motion: StoneMotion = StoneMotion(look)) : View(context) {
    private val body = Path()
    private var bodyStretch = Float.NaN
    private val mouth = Path()
    private val eyes = Path()
    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.edge
        style = Paint.Style.FILL_AND_STROKE
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.stone }
    private val dark = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.dark }
    private val eye = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.onStone }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.onStone
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    init {
        isForceDarkAllowed = false
    }

    var expression
        get() = motion.expression
        set(value) {
            motion.expression = value
            invalidate()
        }

    override fun onDraw(canvas: Canvas) {
        if (motion.step()) postInvalidateOnAnimation()
        val scale = height / VIEW
        val stretch = motion.stretch
        val middle = mix(INSET + HALF, LONG_INSET + LONG_HALF, stretch) * scale
        val x = when (motion.side) {
            Side.LEFT -> middle
            Side.MIDDLE -> width / 2f
            Side.RIGHT -> width - middle
        }
        canvas.translate(x, height / 2f)
        canvas.scale(scale, scale)
        canvas.translate(0f, -MIDDLE_Y)
        motion.pose(canvas)
        rim.strokeWidth = 2 * look.px(RIM_DP) / scale
        if (bodyStretch != stretch) shapeBody(stretch)
        canvas.drawPath(body, rim)
        canvas.drawPath(body, fill)
        motion.shapeMouth(mouth)
        if (motion.laughs) canvas.drawPath(mouth, dark)
        line.strokeWidth = motion.lineWidth
        canvas.drawPath(mouth, line)
        motion.drawEyes(canvas, eyes, line, eye)
    }

    /** The mark's `M7 66C7 32 24 8 50 8s43 24 43 58c0 22-16 32-43 32S7 88 7 66Z`, drawn apart at its middle. */
    private fun shapeBody(stretch: Float) {
        bodyStretch = stretch
        val end = mix(HALF, LONG_HALF, stretch)
        val bend = mix(HALF, LONG_BEND, stretch)
        val flat = end - bend
        val top = flat + bend * 26 / HALF
        val bottom = flat + bend * 27 / HALF
        body.rewind()
        body.moveTo(-end, 66f)
        body.cubicTo(-end, 32f, -top, 8f, -flat, 8f)
        body.lineTo(flat, 8f)
        body.cubicTo(top, 8f, end, 32f, end, 66f)
        body.cubicTo(end, 88f, bottom, 98f, flat, 98f)
        body.lineTo(-flat, 98f)
        body.cubicTo(-bottom, 98f, -end, 88f, -end, 66f)
        body.close()
    }
}
