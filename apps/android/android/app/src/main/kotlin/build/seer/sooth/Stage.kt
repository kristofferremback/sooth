package build.seer.sooth

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.view.Choreographer
import android.view.View
import android.widget.ScrollView
import androidx.core.view.doOnPreDraw
import build.seer.sooth.bubble.Expression
import build.seer.sooth.bubble.Look
import build.seer.sooth.bubble.StoneMotion
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.views.view.ReactViewGroup
import kotlin.math.hypot
import kotlin.math.roundToInt

/** Not in a list. */
const val NO_ORDER = -2

private const val COVER_MS = 160L

/** Before the shifts in the numbers of a moment. */
private const val LIPS = 0
private const val OPACITY = 1
private const val MOUTH = 2
private const val SHIFTS = 8

/** The mark's mouth, in the units of the mark. */
private const val MARK_MOUTH = 46f
private const val MARK_MOUTH_Y = 66f

/** All that moves when the stone goes somewhere, as src/flight.ts worked it out, in pixels. */
class Flight(map: ReadableMap, density: Float) {
    val id = map.getInt("id")
    val place = map.getString("place")!!
    val under = map.getBoolean("under")
    val lands = map.getInt("lands")
    val scrollTo = map.getDouble("scrollTo").toFloat() * density
    val bands = map.getArray("bands")!!.let { array -> IntArray(array.size()) { array.getInt(it) } }
    val body = map.getString("body")!!
    val dock = map.getString("dock")!!
    private val stepMs = map.getDouble("stepMs").toFloat()
    private val stride = SHIFTS + bands.size + 1 + count(body) + count(dock)
    private val numbers = map.getArray("numbers")!!.let { array ->
        FloatArray(array.size()) { array.getDouble(it).toFloat() * if (it % stride == OPACITY) 1f else density }
    }
    private val last = numbers.size / stride - 1

    /** What there is to draw now. */
    val now = FloatArray(stride)
    var moment = 0f
        private set
    val lies: Boolean
        get() = moment >= last
    val flies: Boolean
        get() = moment < lands

    init {
        goTo(0f)
    }

    fun goTo(ms: Float) {
        moment = (ms / stepMs).coerceAtMost(last.toFloat())
        val index = moment.toInt()
        val part = moment - index
        val from = index * stride
        val to = minOf(index + 1, last) * stride
        for (i in 0 until stride) now[i] = numbers[from + i] + (numbers[to + i] - numbers[from + i]) * part
    }

    fun shiftOf(order: Int): Float {
        val band = bands.indexOfFirst { order <= it }
        return now[SHIFTS + if (band < 0) bands.size else band]
    }

    fun shapeBody(path: Path) = shape(path, body, SHIFTS + bands.size + 1)

    fun shapeDock(path: Path) = shape(path, dock, stride - count(dock))

    private fun shape(path: Path, commands: String, start: Int) {
        var i = start
        path.rewind()
        for (command in commands) {
            when (command) {
                'M' -> path.moveTo(now[i], now[i + 1])
                'L' -> path.lineTo(now[i], now[i + 1])
                'C' -> path.cubicTo(now[i], now[i + 1], now[i + 2], now[i + 3], now[i + 4], now[i + 5])
                'Z' -> path.close()
            }
            i += size(command)
        }
    }

    private companion object {
        fun size(command: Char) = when (command) {
            'C' -> 6
            'Z' -> 0
            else -> 2
        }

        fun count(commands: String) = commands.sumOf { size(it) }
    }
}

/** The screen that the stone lives on. It draws him over everything while he goes somewhere, and moves the list. */
@SuppressLint("ViewConstructor")
class Stage(context: Context, private val look: Look) : ReactViewGroup(context), Choreographer.FrameCallback {
    private val cells = mutableSetOf<Cell>()
    private val body = Path()
    private val dock = Path()
    private val mouth = Path()
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.onStone
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val motion = StoneMotion(look)
    private var chewed = false
    private var startedAt = 0L
    private var awaited = false
    var flight: Flight? = null
        private set
    private var place: Cell? = null
    private val from = IntArray(2)
    private val to = IntArray(2)

    fun play(next: Flight) {
        flight = next
        startedAt = 0
        shown = next.id to 0f
        // What the list has in it may have another size from this frame on, and still has the old one here.
        if (next.scrollTo >= 0) doOnPreDraw { scroll(next.scrollTo.roundToInt()) }
        apply()
        await()
    }

    fun setExpression(expression: Expression) {
        motion.expression = expression
        chewed = true
        redraw()
    }

    fun add(cell: Cell) {
        cells += cell
        val flight = flight ?: return
        if (cell.name.isEmpty()) cell.move(flight, cell.holds(place)) else apply()
    }

    fun remove(cell: Cell) {
        cells -= cell
        if (place === cell) place = null
    }

    override fun doFrame(nanos: Long) {
        awaited = false
        val flight = flight ?: return
        if (startedAt == 0L) startedAt = nanos
        flight.goTo((nanos - startedAt) / 1_000_000f)
        shown = flight.id to flight.moment
        apply()
        if (!flight.lies) await()
    }

    private fun await() {
        if (awaited || !isAttachedToWindow) return
        awaited = true
        Choreographer.getInstance().postFrameCallback(this)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (flight?.lies == false) await()
    }

    override fun onDetachedFromWindow() {
        Choreographer.getInstance().removeFrameCallback(this)
        awaited = false
        super.onDetachedFromWindow()
    }

    private fun apply() {
        val flight = flight ?: return
        flight.shapeBody(body)
        flight.shapeDock(dock)
        place = cells.find { it.name == flight.place }
        for (cell in cells) cell.move(flight, holds = cell.holds(place))
        redraw()
    }

    private fun redraw() {
        invalidate()
        for (cell in cells) if (cell.dock || cell === place) cell.invalidate()
    }

    private fun scroll(y: Int) {
        var view: View? = cells.firstOrNull { it.order != NO_ORDER && it.isShown }
        while (view != null && view !is ScrollView) view = view.parent as? View
        view?.scrollTo(view.scrollX, y)
        // Which by itself is only seen a frame later.
        view?.invalidate()
    }

    override fun dispatchDraw(canvas: Canvas) {
        val flight = flight
        val place = place
        if (flight == null || place == null) return super.dispatchDraw(canvas)
        if (flight.under) at(place, canvas) { drawBody(canvas) }
        super.dispatchDraw(canvas)
        if (!flight.under && !flight.flies) return
        at(place, canvas) {
            // Where it is may have scrolled out of him.
            if (flight.under) clip(canvas) else drawBody(canvas)
            drawMouth(canvas)
        }
    }

    private inline fun at(cell: Cell, canvas: Canvas, draw: () -> Unit) {
        getLocationInWindow(from)
        cell.getLocationInWindow(to)
        val saved = canvas.save()
        canvas.translate((to[0] - from[0]).toFloat(), (to[1] - from[1]).toFloat())
        draw()
        canvas.restoreToCount(saved)
    }

    fun drawBody(canvas: Canvas) {
        fill.color = look.stone
        canvas.drawPath(body, fill)
    }

    fun drawDock(canvas: Canvas) {
        fill.color = DOCK
        canvas.drawPath(dock, fill)
    }

    fun clip(canvas: Canvas) = canvas.clipPath(body)

    /** His own, or the one that chews in the same place. */
    fun drawMouth(canvas: Canvas) {
        val now = flight!!.now
        if (chewed) {
            chewed = motion.step() || motion.expression != Expression.REST
            if (chewed && look.moves) postOnAnimation(::redraw)
        }
        if (!chewed) {
            line.strokeWidth = now[LIPS]
            mouth.rewind()
            mouth.moveTo(now[MOUTH], now[MOUTH + 1])
            mouth.quadTo(now[MOUTH + 2], now[MOUTH + 3], now[MOUTH + 4], now[MOUTH + 5])
            return canvas.drawPath(mouth, line)
        }
        val saved = canvas.save()
        val scale = hypot(now[MOUTH + 4] - now[MOUTH], now[MOUTH + 5] - now[MOUTH + 1]) / MARK_MOUTH
        canvas.translate((now[MOUTH] + now[MOUTH + 4]) / 2, (now[MOUTH + 1] + now[MOUTH + 5]) / 2)
        canvas.scale(scale, scale)
        canvas.translate(0f, -MARK_MOUTH_Y)
        line.strokeWidth = now[LIPS] / scale
        motion.shapeMouth(mouth)
        canvas.drawPath(mouth, line)
        canvas.restoreToCount(saved)
    }

    companion object {
        private const val DOCK = 0xff1a2334.toInt()

        /** The last moment that was shown, for JavaScript to go on from. */
        @Volatile
        var shown = 0 to 0f
            private set
    }
}

/** A place for the stone, or something in a list that moves out of its way. */
class Cell(context: Context) : ReactViewGroup(context) {
    var name = ""
    var dock = false
    var order = NO_ORDER
        set(value) {
            field = value
            stage?.add(this)
        }
    var covered = false
        set(value) {
            if (field == value) return
            field = value
            if (isAttachedToWindow && value) animate().alpha(0f).setDuration(COVER_MS) else {
                animate().cancel()
                alpha = if (value) 0f else 1f
            }
        }
    private var stage: Stage? = null
    private var opacity = 1f

    fun holds(place: Cell?): Boolean {
        var view: Any? = place
        while (view != null && view !is Stage) {
            if (view === this) return true
            view = (view as View).parent
        }
        return false
    }

    fun move(flight: Flight, holds: Boolean) {
        if (order != NO_ORDER) {
            translationY = flight.shiftOf(order)
            // Over the rows after it, which it covers while they still have to make room.
            translationZ = if (holds) 1f else 0f
        }
        if (name.isEmpty() || dock) return
        opacity = if (flight.place == name) flight.now[OPACITY] else 0f
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        var view = parent
        while (view != null && view !is Stage) view = view.parent
        stage = view as? Stage
        stage?.add(this)
    }

    override fun onDetachedFromWindow() {
        stage?.remove(this)
        stage = null
        super.onDetachedFromWindow()
    }

    override fun dispatchDraw(canvas: Canvas) {
        val stage = stage
        val flight = stage?.flight
        if (name.isEmpty() || flight == null) return super.dispatchDraw(canvas)
        if (dock) stage.drawDock(canvas)
        val here = flight.place == name
        val draws = here && !flight.under && !flight.flies
        if (draws) stage.drawBody(canvas)
        if (dock) {
            super.dispatchDraw(canvas)
        } else if (here && opacity > 0) {
            val saved = canvas.save()
            stage.clip(canvas)
            if (opacity < 1) canvas.saveLayerAlpha(null, (opacity * 255).roundToInt())
            super.dispatchDraw(canvas)
            canvas.restoreToCount(saved)
        }
        if (draws) stage.drawMouth(canvas)
    }
}
