package build.seer.sooth.bubble

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.view.View
import android.view.animation.AnimationUtils
import androidx.core.graphics.PathParser
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos

private const val STONE = "M7 66C7 32 24 8 50 8s43 24 43 58c0 22-16 32-43 32S7 88 7 66Z"

/** The box of the mark, as in its SVG: x 4 to 96, y 2 to 102. */
private const val BOX_CENTER_X = 50f
private const val BOX_CENTER_Y = 53f

/** The whole view, in which the stone is 86 wide and 90 high. The rest is room for the rim. */
private const val VIEW_UNITS = 105f
private const val RIM_DP = 1.5f
private const val MOUTH_UNITS = 8f

/**
 * The mark's mouths, each as a start and four curves of a control point and an end. Having the same shape, one can
 * turn into another.
 */
private val REST = floatArrayOf(
    27f, 62f, 32.75f, 65.5f, 38.5f, 67.25f, 44.25f, 69f, 50f, 69f, 55.75f, 69f, 61.5f, 67.25f, 67.25f, 65.5f, 73f, 62f,
)
private val TALK = floatArrayOf(
    22f, 62f, 29f, 47f, 36f, 62f, 43f, 77f, 50f, 62f, 57f, 47f, 64f, 62f, 71f, 77f, 78f, 62f,
)
private val LOUD = floatArrayOf(
    20f, 62f, 27.5f, 28f, 35f, 62f, 42.5f, 96f, 50f, 62f, 57.5f, 28f, 65f, 62f, 72.5f, 96f, 80f, 62f,
)
private val WRITTEN = floatArrayOf(
    31f, 62f, 34.25f, 65.25f, 37.5f, 68.5f, 40.75f, 71.75f, 44f, 75f,
    50.5f, 67.75f, 57f, 60.5f, 63.5f, 53.25f, 70f, 46f,
)

/** How much of the way to the microphone's level the mouth goes in one frame of the screen. */
private const val FOLLOW = 0.28f
private const val MURMUR_MS = 1_800f

enum class Expression { REST, LISTENING, WAITING, WRITTEN }

/** The pebble with its mouth. */
@SuppressLint("ViewConstructor")
class Stone(context: Context, private val look: Look) : View(context) {
    private val body = PathParser.createPathFromPathData(STONE)
    private val mouth = Path()
    private val points = FloatArray(REST.size)
    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.edge
        style = Paint.Style.FILL_AND_STROKE
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.stone }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.onStone
        style = Paint.Style.STROKE
        strokeWidth = MOUTH_UNITS
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    init {
        isForceDarkAllowed = false
    }

    /** From 0 for the mouth at rest over 0.5 for `talk` to 1 for `loud`. */
    private var openness = 0f

    /** From 0 for a mouth to 1 for the tick. */
    private var written = 0f
    private var since = 0L

    /** The microphone's, from 0 to 1. */
    var level = 0f

    var expression = Expression.REST
        set(value) {
            if (field == value) return
            field = value
            since = AnimationUtils.currentAnimationTimeMillis()
            invalidate()
        }

    override fun onDraw(canvas: Canvas) {
        move()
        val scale = width / VIEW_UNITS
        canvas.translate(width / 2f, height / 2f)
        canvas.scale(scale, scale)
        canvas.translate(-BOX_CENTER_X, -BOX_CENTER_Y)
        rim.strokeWidth = 2 * look.px(RIM_DP) / scale
        canvas.drawPath(body, rim)
        canvas.drawPath(body, fill)
        shapeMouth()
        canvas.drawPath(mouth, line)
    }

    private fun move() {
        val target = when (expression) {
            Expression.LISTENING -> if (look.moves) level else 0.5f
            Expression.WAITING -> if (look.moves) murmur() else 0.5f
            Expression.REST, Expression.WRITTEN -> 0f
        }
        val tick = if (expression == Expression.WRITTEN) 1f else 0f
        if (!look.moves) {
            openness = target
            written = tick
            return
        }
        openness += (target - openness) * FOLLOW
        written += (tick - written) * FOLLOW
        val settled = expression == Expression.REST || expression == Expression.WRITTEN
        if (settled && maxOf(openness, abs(tick - written)) < 0.005f) {
            openness = 0f
            written = tick
        } else {
            postInvalidateOnAnimation()
        }
    }

    private fun murmur(): Float {
        val turns = (AnimationUtils.currentAnimationTimeMillis() - since) / MURMUR_MS
        return 0.3f - 0.3f * cos(turns * 2 * PI).toFloat()
    }

    private fun shapeMouth() {
        val (from, to) = if (openness < 0.5f) REST to TALK else TALK to LOUD
        val part = if (openness < 0.5f) openness * 2 else openness * 2 - 1
        for (i in points.indices) {
            val spoken = from[i] + (to[i] - from[i]) * part
            points[i] = spoken + (WRITTEN[i] - spoken) * written
        }
        mouth.rewind()
        mouth.moveTo(points[0], points[1])
        for (i in 2 until points.size step 4) mouth.quadTo(points[i], points[i + 1], points[i + 2], points[i + 3])
    }
}
