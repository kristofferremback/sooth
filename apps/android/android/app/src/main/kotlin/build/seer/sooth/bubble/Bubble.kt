package build.seer.sooth.bubble

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.Rect
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.accessibility.AccessibilityManager
import build.seer.sooth.R
import build.seer.sooth.Settings
import build.seer.sooth.Spot
import kotlin.math.hypot
import kotlin.math.roundToInt

private const val WINDOW_DP = 56f
private const val MARGIN_DP = 4f
private const val GAP_DP = 4f
private const val PANEL_DP = 320f

/** Enough for the panel with one line. Over a keyboard that leaves less, as some do in landscape, it is drawn. */
private const val ROOM_DP = 112f

/** Android shows what was copied in the lower left. A notice about it stays above that. */
private const val CLIPBOARD_PREVIEW_DP = 150f

/** The focus often leaves one field a moment before it is in the next. */
private const val LEAVE_AFTER_MS = 150L

sealed interface BubbleState {
    data object Rest : BubbleState

    data class Recording(val settled: String = "", val partial: String = "", val problem: String? = null) : BubbleState

    data object Waiting : BubbleState

    data object Done : BubbleState

    data class Noticing(val notice: Notice) : BubbleState
}

interface BubbleActions {
    fun tapStone()

    fun finish()

    fun cancel()

    fun touchNotice()

    /** Its button was used. */
    fun closeNotice()
}

/** The stone and its panel, as two windows over everything else that never take the focus. Only draws and places. */
class Bubble(private val context: Context, private val settings: Settings, private val actions: BubbleActions) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private val accessibility = context.getSystemService(AccessibilityManager::class.java)
    private var look = Look(context)
    private var stone = createStone()
    private val stoneAt = layoutParams("Sooth", look.dp(WINDOW_DP), look.dp(WINDOW_DP))
    private var panel: Panel? = null
    private var sliding: ValueAnimator? = null
    private var added = false
    private var leaving = false

    var state: BubbleState = BubbleState.Rest
        private set

    /** Where the keyboard begins, if there is one. */
    private var keyboardTop: Int? = null
    private var fieldFocused = false
    private var hidden = false

    /** At rest it is only there for someone who types: with a field for words in use and the keyboard open. */
    private val wanted: Boolean
        get() = state !is BubbleState.Rest || !hidden && fieldFocused && keyboardTop != null

    fun show(next: BubbleState) {
        val old = state
        state = next
        val stays = old is BubbleState.Recording && next is BubbleState.Recording ||
            old is BubbleState.Waiting && next is BubbleState.Waiting ||
            old is BubbleState.Noticing && next is BubbleState.Noticing && old.notice === next.notice
        if (stays) {
            val problem = (next as? BubbleState.Recording)?.problem
            if (problem != (old as? BubbleState.Recording)?.problem) say(problem)
            return update()
        }
        closePanel()
        describe()
        openPanel()
        update()
        place()
        // Only a stone that is on the screen can say something.
        announce(old)
    }

    private fun update() {
        val state = state
        stone.expression = when (state) {
            BubbleState.Rest, is BubbleState.Noticing -> Expression.REST
            is BubbleState.Recording -> Expression.LISTENING
            BubbleState.Waiting -> Expression.WAITING
            BubbleState.Done -> Expression.WRITTEN
        }
        if (state is BubbleState.Recording) {
            (panel as? LivePanel)?.show(state.settled, state.partial, state.problem)
        }
    }

    fun level(level: Float) {
        stone.level = level
    }

    fun fieldFocused(focused: Boolean) {
        if (fieldFocused == focused) return
        fieldFocused = focused
        place()
    }

    fun keyboard(top: Int?) {
        if (keyboardTop == top) return
        keyboardTop = top
        place()
    }

    /** Switched off in the app. */
    fun hide(hide: Boolean) {
        hidden = hide
        place()
    }

    fun vibrate(constant: Int) {
        stone.performHapticFeedback(constant)
    }

    /** Another orientation or text size: everything is made anew, as it was. */
    fun recreate() {
        remove()
        look = Look(context)
        stone = createStone()
        stoneAt.width = look.dp(WINDOW_DP)
        stoneAt.height = look.dp(WINDOW_DP)
        describe()
        openPanel()
        update()
        place()
    }

    fun remove() {
        sliding?.cancel()
        stone.animate().cancel()
        panel?.let(windows::removeViewImmediate)
        panel = null
        if (added) windows.removeViewImmediate(stone)
        added = false
        leaving = false
    }

    /** For tests: the middle of each thing that can be tapped now. */
    fun targets(): Map<String, Pair<Int, Int>> {
        val views = mutableMapOf<String, View>()
        if (added && !leaving) views["stone"] = stone
        (panel as? LivePanel)?.let { views += mapOf("cross" to it.cross, "tick" to it.tick) }
        return views.mapValues { (_, view) ->
            val at = IntArray(2).also(view::getLocationOnScreen)
            at[0] + view.width / 2 to at[1] + view.height / 2
        }
    }

    private fun createStone() = Stone(context, look).apply {
        setOnClickListener { actions.tapStone() }
        setOnTouchListener(Drag())
        accessibilityDelegate = AsButton
        addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
            view.systemGestureExclusionRects = listOf(Rect(0, 0, view.width, view.height))
        }
    }

    private object AsButton : View.AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(
            host: View,
            info: android.view.accessibility.AccessibilityNodeInfo,
        ) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = android.widget.Button::class.java.name
        }
    }

    private fun describe() {
        stone.contentDescription = context.getString(
            if (state is BubbleState.Recording) R.string.finish else R.string.stone_start,
        )
        stone.stateDescription = when (state) {
            is BubbleState.Recording -> context.getString(R.string.state_recording)
            BubbleState.Waiting -> context.getString(R.string.state_waiting)
            BubbleState.Done -> context.getString(R.string.state_done)
            BubbleState.Rest, is BubbleState.Noticing -> null
        }
    }

    private fun announce(old: BubbleState) {
        val cancelled = old is BubbleState.Recording && state is BubbleState.Rest
        val state = state
        say(
            when {
                cancelled -> context.getString(R.string.state_cancelled)
                state is BubbleState.Noticing -> state.notice.text
                else -> stone.stateDescription
            },
        )
    }

    /** The bubble never has the focus, which is what Android would rather announce. */
    @Suppress("DEPRECATION")
    private fun say(words: CharSequence?) {
        if (words != null) stone.announceForAccessibility(words)
    }

    private fun openPanel() {
        val next = when (val state = state) {
            is BubbleState.Recording -> LivePanel(context, look, actions::cancel, actions::finish)
            is BubbleState.Noticing -> NoticePanel(context, look, state.notice, actions::closeNotice).apply {
                setOnClickListener { actions.touchNotice() }
            }
            else -> return
        }
        panel = next
    }

    private fun closePanel() {
        val closing = panel ?: return
        panel = null
        // A touch on its way out would land on a button that no longer means anything.
        closing.isEnabled = false
        val at = closing.layoutParams as? LayoutParams ?: return
        at.flags = at.flags or LayoutParams.FLAG_NOT_TOUCHABLE
        windows.updateViewLayout(closing, at)
        closing.animate().alpha(0f).scaleX(SHUT).scaleY(SHUT).setDuration(MORPH_MS).setInterpolator(MORPH)
            .setListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) {
                    if (closing.isAttachedToWindow) windows.removeViewImmediate(closing)
                }
            })
    }

    private fun landscape() =
        context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

    /** What may be drawn on, without system bars, cut-outs and the keyboard. */
    private fun free(): Rect {
        val metrics = windows.currentWindowMetrics
        val taken = metrics.windowInsets.getInsetsIgnoringVisibility(
            WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout(),
        )
        val margin = look.dp(MARGIN_DP)
        val bounds = metrics.bounds
        val free = Rect(
            bounds.left + taken.left + margin, bounds.top + taken.top + margin,
            bounds.right - taken.right - margin, bounds.bottom - taken.bottom - margin,
        )
        val aboveKeyboard = keyboardTop?.minus(margin) ?: return free
        val needed = if (panel == null) stoneAt.height else look.dp(ROOM_DP)
        if (aboveKeyboard - free.top >= needed) free.bottom = minOf(free.bottom, aboveKeyboard)
        return free
    }

    private fun place() {
        if (!wanted) return leave()
        val free = free()
        val spot = settings.spot(landscape())
        val x = if (spot.right) free.right - stoneAt.width else free.left
        // A keyboard that closes under an open panel leaves both where they are.
        val stays = added && panel != null && stoneAt.y in free.top..free.bottom - stoneAt.height && stoneAt.x == x
        val y = if (stays) {
            stoneAt.y
        } else {
            val whole = (windows.currentWindowMetrics.bounds.height() - stoneAt.height) * spot.height
            whole.roundToInt().coerceIn(free.top, maxOf(free.top, free.bottom - stoneAt.height))
        }
        if (added) slideTo(x, y) else addStone(x, y)
        stay()
        placePanel(free, spot.right, x, y)
    }

    private fun addStone(x: Int, y: Int) {
        stoneAt.x = x
        stoneAt.y = y
        stone.alpha = 0f
        windows.addView(stone, stoneAt)
        added = true
        fade(1f)
    }

    private fun leave() {
        if (!added || leaving) return
        leaving = true
        fade(0f).setStartDelay(LEAVE_AFTER_MS).withEndAction(::remove)
    }

    private fun stay() {
        if (!leaving) return
        leaving = false
        fade(1f)
    }

    /** Takes the place of the fade before it, and of what was to happen after that. */
    private fun fade(alpha: Float) = stone.animate().alpha(alpha).setStartDelay(0).withEndAction(null)
        .setDuration(MORPH_MS).setInterpolator(MORPH)

    private fun placePanel(free: Rect, stoneOnRight: Boolean, stoneX: Int, stoneY: Int) {
        val panel = panel ?: return
        val gap = look.dp(GAP_DP)
        val room = if (stoneOnRight) stoneX - gap - free.left else free.right - stoneX - stoneAt.width - gap
        val width = minOf(look.dp(PANEL_DP), room)
        (panel as? LivePanel)?.fit(free.height())
        panel.measure(
            View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(free.height(), View.MeasureSpec.AT_MOST),
        )
        val at = panel.layoutParams as? LayoutParams ?: layoutParams("Sooth panel", width, 0)
        at.width = width
        at.height = panel.measuredHeight
        at.x = if (stoneOnRight) stoneX - gap - width else stoneX + stoneAt.width + gap
        val copied = (state as? BubbleState.Noticing)?.notice?.copied == true
        val bottom = free.bottom - if (copied) look.dp(CLIPBOARD_PREVIEW_DP) else 0
        at.y = (stoneY + (stoneAt.height - at.height) / 2).coerceIn(free.top, maxOf(free.top, bottom - at.height))
        if (panel.parent != null) return windows.updateViewLayout(panel, at)
        windows.addView(panel, at)
        panel.pivotX = if (stoneOnRight) width.toFloat() else 0f
        panel.pivotY = (stoneY + stoneAt.height / 2f - at.y).coerceIn(0f, at.height.toFloat())
        panel.alpha = 0f
        panel.scaleX = SHUT
        panel.scaleY = SHUT
        panel.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(MORPH_MS).setInterpolator(MORPH)
    }

    private fun slideTo(x: Int, y: Int) {
        sliding?.cancel()
        if (stoneAt.x == x && stoneAt.y == y) return
        val fromX = stoneAt.x
        val fromY = stoneAt.y
        sliding = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = MORPH_MS
            interpolator = MORPH
            addUpdateListener {
                val part = it.animatedValue as Float
                moveStone(fromX + ((x - fromX) * part).roundToInt(), fromY + ((y - fromY) * part).roundToInt())
            }
            start()
        }
    }

    private fun moveStone(x: Int, y: Int) {
        if (!added) return
        stoneAt.x = x
        stoneAt.y = y
        windows.updateViewLayout(stone, stoneAt)
    }

    private fun layoutParams(name: String, width: Int, height: Int) = LayoutParams(
        width, height, LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_LAYOUT_IN_SCREEN or LayoutParams.FLAG_LAYOUT_NO_LIMITS,
        PixelFormat.TRANSLUCENT,
    ).apply {
        @Suppress("RtlHardcoded")
        gravity = Gravity.LEFT or Gravity.TOP
        layoutInDisplayCutoutMode = LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        title = name
    }

    /** Moves the stone with the finger, and lets it go to the nearer edge. */
    private inner class Drag : View.OnTouchListener {
        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private var downX = 0f
        private var downY = 0f
        private var fromX = 0
        private var fromY = 0
        private var dragging = false

        override fun onTouch(view: View, event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    fromX = stoneAt.x
                    fromY = stoneAt.y
                    dragging = false
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downX
                    val dy = event.rawY - downY
                    // While the panel is open the stone stays where it was tapped.
                    if (panel == null && hypot(dx, dy) > slop) dragging = true
                    if (dragging) {
                        sliding?.cancel()
                        moveStone(fromX + dx.roundToInt(), fromY + dy.roundToInt())
                    }
                }
                MotionEvent.ACTION_UP -> when {
                    dragging -> drop()
                    hypot(event.rawX - downX, event.rawY - downY) <= slop -> view.performClick()
                }
                MotionEvent.ACTION_CANCEL -> if (dragging) drop()
            }
            return true
        }

        private fun drop() {
            dragging = false
            val bounds = windows.currentWindowMetrics.bounds
            val height = stoneAt.y.toFloat() / (bounds.height() - stoneAt.height)
            val spot = Spot(stoneAt.x + stoneAt.width / 2 > bounds.width() / 2, height.coerceIn(0f, 1f))
            settings.rememberSpot(landscape(), spot)
            place()
        }
    }

    /** How long a notice stays, which is longer for people who told Android that they need it. */
    fun noticeMs(notice: Notice): Int {
        val controls = if (notice.action == null) 0 else AccessibilityManager.FLAG_CONTENT_CONTROLS
        return accessibility.getRecommendedTimeoutMillis(6_000, AccessibilityManager.FLAG_CONTENT_TEXT or controls)
    }

    private companion object {
        const val SHUT = 0.92f
    }
}

/** What the hand feels at the start, the tick and the cross. */
object Haptics {
    const val START = HapticFeedbackConstants.GESTURE_START
    const val FINISH = HapticFeedbackConstants.CONFIRM
    const val CANCEL = HapticFeedbackConstants.REJECT
}
