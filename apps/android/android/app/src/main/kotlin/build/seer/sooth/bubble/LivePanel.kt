package build.seer.sooth.bubble

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Region
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.PathInterpolator
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.graphics.PathParser
import build.seer.sooth.R
import build.seer.sooth.Size
import build.seer.sooth.take.Tidied
import kotlin.math.roundToInt

private const val CORNER_DP = 24f
private const val SIDE_DP = 18f

/** Between the stone and the words beside it. */
private const val GAP_DP = 8f
private const val NOTE_TOP_DP = 12f

/** Around the time, and between it and the stone. */
private const val TIME_SIDE_DP = 8f
private const val TIME_EDGE_DP = 2f
private const val TIME_GAP_DP = 4f

/** What the largest size adds even before anything is written. */
private const val LEAST_RISE_DP = 60f

private const val ICON_DP = 24f
private const val ICON_UNITS = 24f
private const val CROSS = "M7 7L17 17M17 7L7 17"
private const val TICK = "M5 12.5L10 17.5L19.5 7"

/** How long the words take to slide into the mouth. */
private const val EAT_MS = 470L

/** Slow at first, as the words have to get going. */
private val SWALLOW = PathInterpolator(0.5f, 0f, 0.8f, 0.6f)

/**
 * The take being spoken: the long stone, and the card with the words that comes out of it. Its window has room for the
 * largest card, so that nothing has to wait for it to change its size, but only takes the touches on what it shows.
 */
@SuppressLint("ViewConstructor")
class LivePanel(
    context: Context,
    private val look: Look,
    private val motion: StoneMotion,
    private val talkingSince: Long,
    private val actions: Actions,
) : ViewGroup(context) {
    interface Actions {
        fun cancel()

        fun finish()

        fun nextSize()

        /** Sees every touch on the stone. True when it moves the stone. */
        fun drag(event: MotionEvent): Boolean

        /** The stone is round again. */
        fun closed()
    }

    /** What moves. */
    private class Shape {
        var stretch = 0f
        var spread = 0f
        var rise = 0f
        var line = 0f
        var note = 0f
        var aboveLine = 0f
        var pane = 0f
        var shift = 0f

        /** A card that is drawn in gets low before it gets narrow. */
        val height: Float
            get() = rise * spread

        fun set(other: Shape) = between(other, other, 1f)

        fun between(from: Shape, to: Shape, part: Float) {
            stretch = mix(from.stretch, to.stretch, part)
            spread = mix(from.spread, to.spread, part)
            rise = mix(from.rise, to.rise, part)
            line = mix(from.line, to.line, part)
            note = mix(from.note, to.note, part)
            aboveLine = mix(from.aboveLine, to.aboveLine, part)
            pane = mix(from.pane, to.pane, part)
            shift = mix(from.shift, to.shift, part)
        }
    }

    private val now = Shape().apply { stretch = motion.stretch }
    private val from = Shape()
    private val to = Shape()
    private val moving = ValueAnimator.ofFloat(0f, 1f).apply {
        interpolator = null
        addUpdateListener {
            val ms = it.animatedFraction * it.duration
            now.between(from, to, MORPH.getInterpolation(minOf(1f, ms / MORPH_MS)))
            if (eaten) now.spread = mix(from.spread, to.spread, SWALLOW.getInterpolation(ms / EAT_MS))
            apply()
            if (it.animatedFraction == 1f && closing) {
                if (stone.expression == Expression.EATING) stone.expression = Expression.CHEWING
                actions.closed()
            }
        }
    }

    val stone = Stone(context, look, motion)
    private val cross = IconButton(context, look, CROSS).apply {
        contentDescription = context.getString(R.string.cancel)
        setOnClickListener { actions.cancel() }
    }
    private val mouth = View(context).apply {
        accessibilityDelegate = AsButton
        setOnClickListener { actions.nextSize() }
    }
    private val tick = IconButton(context, look, TICK).apply {
        contentDescription = context.getString(R.string.finish)
        setOnClickListener { actions.finish() }
    }
    private val buttons = LinearLayout(context).apply {
        for (button in listOf(cross, mouth, tick)) addView(button, LinearLayout.LayoutParams(0, -1, 1f))
    }

    @SuppressLint("ClickableViewAccessibility")
    private val grip = object : FrameLayout(context) {
        init {
            clipChildren = false
            addView(stone)
            addView(buttons)
            addOnLayoutChangeListener(KeepsGestures)
        }

        override fun onInterceptTouchEvent(event: MotionEvent) = actions.drag(event)

        override fun onTouchEvent(event: MotionEvent): Boolean {
            actions.drag(event)
            return true
        }
    }
    private val line = WordLine(context, look)
    private val note = look.text(15f).apply { setTextColor(look.quiet) }
    private val pane = WrittenText(context, look, actions::nextSize)

    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.edge
        style = Paint.Style.FILL_AND_STROKE
        strokeWidth = 2 * look.px(RIM_DP)
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.lifted }
    private val time = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.quiet
        typeface = look.plain
        textSize = look.sp(12.5f)
        textAlign = Paint.Align.CENTER
        fontFeatureSettings = "tnum"
    }
    private val timeHeight = time.fontMetrics.run { descent - ascent } + 2 * look.px(TIME_EDGE_DP)
    private val timeSpace = timeHeight + look.px(TIME_GAP_DP)
    private val nextSecond = Runnable(::invalidate)
    private val card = Path()
    private val cardAt = RectF()
    private val corners = FloatArray(8)

    private val free = Rect()
    private val stoneAt = Rect()
    private val row = Rect()

    /** How far the card reaches above the stone when it is out. */
    private var cardRise = 0
    private var touchable = Region()
    private var laidOut = false

    /** Held by a finger, with the card drawn in. */
    private var carried = false
    var closing = false
        private set
    private var eaten = false

    var size = Size.SMALL
        set(value) {
            val was = field
            field = value
            // It can't move between its two places.
            if (Size.MINIMAL in listOf(was, value)) now.note = 0f
            // Out of sight nothing has to change.
            if (value != Size.MINIMAL) line.leavesTidied = value == Size.FULL
            if (was == Size.MINIMAL) line.settle()
            mouth.contentDescription = context.getString(
                when (value) {
                    Size.MINIMAL -> R.string.show_words
                    Size.SMALL -> R.string.show_everything
                    Size.FULL -> R.string.hide_words
                },
            )
            requestLayout()
        }

    init {
        isForceDarkAllowed = false
        clipChildren = false
        // It is larger than what it shows, and that speaks for itself.
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        // Whatever is touched beside the stone is the card.
        setOnClickListener { actions.nextSize() }
        for (child in listOf(pane, note, line, grip)) addView(child)
    }

    fun show(state: BubbleState.Recording) {
        val words = state.words
        line.hint = state.problem == null
        line.show(lineWords(words))
        pane.show((words.tidied ?: Tidied(words.settled, words.settled.length)).text)
        if (state.problem != null) note.text = state.problem
        val visibility = if (state.problem == null) INVISIBLE else VISIBLE
        if (note.visibility != visibility) {
            note.visibility = visibility
            requestLayout()
        }
    }

    /**
     * [x] and [y] are where the round stone is, from which the long one grows away from its edge. All of it is in this
     * view, where [y] is always the same.
     */
    fun place(free: Rect, right: Boolean, x: Int, y: Int) {
        if (motion.onRight != right) now.spread = 0f
        motion.onRight = right
        val left = longLeft(x)
        if (laidOut) now.shift += stoneAt.left - left
        carried = false
        this.free.set(free)
        stoneAt.set(left, y, left + look.dp(LONG_VIEW_DP), y + look.dp(STONE_VIEW_DP))
        requestLayout()
    }

    private fun longLeft(x: Int) = if (motion.onRight) x + look.dp(STONE_VIEW_DP) - look.dp(LONG_VIEW_DP) else x

    /** Of the long stone, when the round one's place is [x]. */
    fun middle(x: Int) = longLeft(x) + stoneAt.width() / 2

    /** Follows a finger until it is placed again. Up and down it goes with its window. */
    fun carry(x: Int) {
        if (!carried) {
            carried = true
            aim()
        }
        for (shape in listOf(now, from, to)) shape.shift = (longLeft(x) - stoneAt.left).toFloat()
        invalidate()
    }

    /** The stone eats the words if [eat] and there are any on the screen. */
    fun close(eat: Boolean) {
        closing = true
        eaten = eat && look.moves && to.spread == 1f && size != Size.MINIMAL
        if (eaten) {
            stone.expression = Expression.EATING
            // The large card folds down to the line, which is what gets eaten.
            line.leavesTidied = false
        }
        aim()
    }

    fun targets(): Map<String, View> {
        val stone = mapOf("cross" to cross, "mouth" to mouth, "tick" to tick)
        return if (size == Size.MINIMAL) stone else stone + ("words" to line)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
        val rim = look.dp(RIM_DP)
        val side = look.dp(SIDE_DP)
        val gap = look.dp(GAP_DP)
        val top = stoneAt.top + look.dp(STONE_TOP_DP)
        val bottom = stoneAt.bottom - look.dp(STONE_TOP_DP)
        if (motion.onRight) {
            row.set(free.left + rim + side, top, stoneAt.left - gap, bottom)
        } else {
            row.set(stoneAt.right + gap, top, free.right - rim - side, bottom)
        }
        val cardWidth = if (motion.onRight) stoneAt.right - free.left else free.right - stoneAt.left
        grip.measure(exactly(stoneAt.width()), exactly(stoneAt.height()))
        line.measure(exactly(row.width()), exactly(row.height()))
        val noteWidth = if (size == Size.MINIMAL) row.width() else cardWidth - 2 * side
        note.measure(exactly(noteWidth), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
        val room = maxOf(0, row.top - free.top - aboveLine())
        // On its way out it stays as it was.
        if (size == Size.FULL) {
            pane.measure(exactly(cardWidth), MeasureSpec.makeMeasureSpec(room, MeasureSpec.AT_MOST))
            val least = minOf(look.dp(LEAST_RISE_DP), room)
            if (pane.measuredHeight < least) pane.measure(exactly(cardWidth), exactly(least))
        }
    }

    private fun exactly(size: Int) = MeasureSpec.makeMeasureSpec(maxOf(0, size), MeasureSpec.EXACTLY)

    /** What is between the line and the text above it: the note, and the time once the card reaches that high. */
    private fun aboveLine(): Int {
        val noted = note.visibility == VISIBLE
        if (size == Size.MINIMAL || size == Size.SMALL && !noted) return 0
        return timeSpace.roundToInt() + if (noted) note.measuredHeight + look.dp(NOTE_TOP_DP) else 0
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        put(grip, stoneAt.left, stoneAt.top)
        put(line, row.left, row.top)
        val beside = size == Size.MINIMAL
        val noteRise = if (beside) maxOf(0, note.measuredHeight + 2 * look.dp(NOTE_TOP_DP) - row.height()) else 0
        val noteTop = if (beside) (row.top - noteRise + row.bottom - note.measuredHeight) / 2 else row.top - aboveLine()
        val cardLeft = if (motion.onRight) free.left else stoneAt.left
        val noteLeft = if (beside) row.left else cardLeft + look.dp(SIDE_DP)
        put(note, noteLeft, noteTop + if (beside) 0 else look.dp(NOTE_TOP_DP))
        put(pane, cardLeft, row.top - aboveLine() - pane.measuredHeight)

        to.line = if (beside) 0f else 1f
        to.note = if (note.visibility == VISIBLE) 1f else 0f
        to.aboveLine = aboveLine().toFloat()
        to.pane = if (size == Size.FULL) 1f else 0f
        cardRise = aboveLine() + when (size) {
            Size.MINIMAL -> if (note.visibility == VISIBLE) noteRise else 0
            Size.SMALL -> 0
            Size.FULL -> pane.measuredHeight
        }
        aim()
        laidOut = true
        limitTouches()
    }

    private fun put(child: View, left: Int, top: Int) =
        child.layout(left, top, left + child.measuredWidth, top + child.measuredHeight)

    /** Sets out for the shape that fits the size, the problem, and whether it is held or closing. */
    private fun aim() {
        val open = !closing && !carried && (size != Size.MINIMAL || note.visibility == VISIBLE)
        to.stretch = if (closing) 0f else 1f
        to.spread = if (open) 1f else 0f
        to.rise = if (open) cardRise.toFloat() else 0f
        if (!carried) to.shift = 0f
        moving.cancel()
        // Made anew while it was open, as when the phone is turned.
        val wasOpen = !laidOut && motion.stretch == 1f
        if (wasOpen || !look.moves) {
            now.set(to)
            apply()
            if (closing) post(actions::closed)
            return
        }
        from.set(now)
        moving.duration = if (eaten) EAT_MS else MORPH_MS
        moving.start()
    }

    private fun apply() {
        motion.stretch = now.stretch
        stone.invalidate()
        buttons.alpha = (2 * now.stretch - 1).coerceIn(0f, 1f)
        // They come and go with the end of the stone that moves.
        val short = (1 - now.stretch) * look.px(GROWTH_DP)
        cross.translationX = if (motion.onRight) short else 0f
        tick.translationX = if (motion.onRight) 0f else -short
        // They come out of the stone with the card, and go back into it.
        line.translationX = farEdge() - farEnd()
        line.alpha = now.line
        note.alpha = now.note
        pane.alpha = now.pane
        // Its top is the card's, so that what was written before moves up with it when there is more.
        pane.translationY = pane.height + now.aboveLine - now.height
        invalidate()
    }

    private fun limitTouches() {
        val region = Region(stoneAt)
        if (to.spread > 0) {
            val left = if (motion.onRight) free.left else stoneAt.left
            val right = if (motion.onRight) stoneAt.right else free.right
            region.op(left, row.top - cardRise, right, row.bottom, Region.Op.UNION)
        }
        if (region == touchable) return
        touchable = region
        // It asks for a layout, which it can't do during one.
        post { rootSurfaceControl?.setTouchableRegion(region) }
    }

    override fun dispatchDraw(canvas: Canvas) {
        canvas.translate(now.shift, 0f)
        if (now.spread > 0) {
            shapeCard()
            canvas.drawPath(card, rim)
            canvas.drawPath(card, fill)
        }
        super.dispatchDraw(canvas)
        drawTime(canvas)
    }

    /** Above the stone, on a card of its own until the one with the words is behind it. */
    private fun drawTime(canvas: Canvas) {
        if (closing) return
        val ms = SystemClock.uptimeMillis() - talkingSince
        removeCallbacks(nextSecond)
        postDelayed(nextSecond, 1_000 - ms % 1_000)
        if (ms < 1_000) return
        val text = shortTime(ms / 1_000)
        val middle = stoneAt.exactCenterX()
        val half = time.measureText(text) / 2 + look.px(TIME_SIDE_DP)
        val bottom = row.top - look.px(TIME_GAP_DP)
        val top = bottom - timeHeight
        val round = timeHeight / 2
        if (now.height < timeHeight) canvas.drawRoundRect(middle - half, top, middle + half, bottom, round, round, rim)
        canvas.drawRoundRect(middle - half, top, middle + half, bottom, round, round, fill)
        canvas.drawText(text, middle, top + look.px(TIME_EDGE_DP) - time.fontMetrics.ascent, time)
    }

    override fun drawChild(canvas: Canvas, child: View, drawingTime: Long): Boolean {
        if (child === grip) return super.drawChild(canvas, child, drawingTime)
        if (now.spread == 0f) return false
        val before = canvas.save()
        canvas.clipPath(card)
        if (child === pane) canvas.clipRect(cardAt.left, cardAt.top, cardAt.right, row.top - now.aboveLine)
        val more = super.drawChild(canvas, child, drawingTime)
        canvas.restoreToCount(before)
        return more
    }

    /** The side of the screen that the card reaches for. */
    private fun farEnd() = if (motion.onRight) free.left + look.px(RIM_DP) else free.right - look.px(RIM_DP)

    /** Where the card's end is now. It comes out of the middle of the stone, long or round. */
    private fun farEdge(): Float {
        val middle = look.px(mix(STONE_VIEW_DP, LONG_VIEW_DP, now.stretch)) / 2
        val stone = if (motion.onRight) stoneAt.right - middle else stoneAt.left + middle
        return mix(stone, farEnd(), now.spread)
    }

    /** At the stone's end it lies just inside of the stone's outline, and at the other end it is round. */
    private fun shapeCard() {
        // Behind the round stone, which has no flat side to lie against, it ends in the middle.
        val inset = look.px(mix(STONE_VIEW_DP / 2, LONG_INSET_DP, now.stretch))
        val near = if (motion.onRight) stoneAt.right - inset else stoneAt.left + inset
        val edge = farEdge()
        cardAt.set(minOf(near, edge), row.top - now.height, maxOf(near, edge), row.bottom.toFloat())
        val round = look.px(CORNER_DP)
        val risen = (now.height / round).coerceIn(0f, 1f)
        val bend = look.px(mix(STONE_DP / 2, LONG_BEND_DP, now.stretch))
        val nearTop = if (motion.onRight) 2 else 0
        val nearBottom = if (motion.onRight) 4 else 6
        corners.fill(round)
        corners[nearTop] = mix(bend, round, risen)
        corners[nearTop + 1] = mix(look.px(BEND_TOP_DP), round, risen)
        corners[nearBottom] = bend
        corners[nearBottom + 1] = look.px(BEND_BOTTOM_DP)
        card.rewind()
        card.addRoundRect(cardAt, corners, Path.Direction.CW)
    }
}

/** `12s` or `2m 50s`, as in the app. */
private fun shortTime(seconds: Long): String {
    if (seconds < 60) return "${seconds}s"
    val rest = seconds % 60
    return "${seconds / 60}m" + if (rest > 0) " ${rest}s" else ""
}

/** A sign on the stone, which is easier to hit than it looks. */
@SuppressLint("ViewConstructor")
private class IconButton(context: Context, look: Look, icon: String) : View(context) {
    private val icon = PathParser.createPathFromPathData(icon)
    private val scale = look.px(ICON_DP) / ICON_UNITS
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.onStone
        style = Paint.Style.STROKE
        strokeWidth = 2f
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    init {
        accessibilityDelegate = AsButton
        isClickable = true
    }

    override fun drawableStateChanged() {
        super.drawableStateChanged()
        alpha = if (isPressed) 0.6f else 1f
    }

    override fun onDraw(canvas: Canvas) {
        canvas.translate(width / 2f, height / 2f)
        canvas.scale(scale, scale)
        canvas.translate(-ICON_UNITS / 2, -ICON_UNITS / 2)
        canvas.drawPath(icon, line)
    }
}

object AsButton : View.AccessibilityDelegate() {
    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        info.className = Button::class.java.name
    }
}

/** At the edge of the screen, a finger that moves it would otherwise go back. */
object KeepsGestures : View.OnLayoutChangeListener {
    override fun onLayoutChange(view: View, l: Int, t: Int, r: Int, b: Int, ol: Int, ot: Int, or: Int, ob: Int) {
        view.systemGestureExclusionRects = listOf(Rect(0, 0, view.width, view.height))
    }
}
