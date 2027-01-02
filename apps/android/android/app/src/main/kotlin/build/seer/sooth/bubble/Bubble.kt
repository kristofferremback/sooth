package build.seer.sooth.bubble

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.Point
import android.graphics.Rect
import android.graphics.Region
import android.os.SystemClock
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.accessibility.AccessibilityManager
import android.widget.FrameLayout
import build.seer.sooth.Host
import build.seer.sooth.R
import build.seer.sooth.Settings
import build.seer.sooth.Size
import build.seer.sooth.Spot
import build.seer.sooth.take.Words
import kotlin.math.hypot
import kotlin.math.roundToInt

private const val MARGIN_DP = 4f
private const val GAP_DP = 4f
private const val PANEL_DP = 320f

/** Enough for the panel with one line. Over a keyboard that leaves less, as some do in landscape, it is drawn. */
private const val ROOM_DP = 112f

/** For what is wrong with the recording, in two lines above the long stone, and what is around them. */
private const val PROBLEM_LINES = 2.6f
private const val AROUND_PROBLEM_DP = 16f

/**
 * OxygenOS and ColorOS take a window over nearly the whole screen for a fraud, and switch the service off two seconds
 * later.
 */
private const val LIVE_PART_OF_SCREEN = 0.5f

/** The second tap of a double tap does nothing, or it would end the take it started. */
private const val DOUBLE_TAP_MS = 350L

/** Android shows what was copied in the lower left. A notice about it stays above that. */
private const val CLIPBOARD_PREVIEW_DP = 150f

/** The focus often leaves one field a moment before it is in the next. */
private const val LEAVE_AFTER_MS = 150L

sealed interface BubbleState {
    data object Rest : BubbleState

    data class Recording(
        val words: Words = Words(),
        val problem: String? = null,
        /** Or there are none to choose how many to see of. */
        val showsWords: Boolean = true,
        val menu: Notice? = null,
    ) : BubbleState

    data object Waiting : BubbleState

    data object Done : BubbleState

    data class Noticing(val notice: Notice) : BubbleState
}

private val BubbleState.notice: Notice?
    get() = when (this) {
        is BubbleState.Noticing -> notice
        is BubbleState.Recording -> menu
        else -> null
    }

interface BubbleActions {
    fun start()

    fun openMenu()

    fun finish()

    fun cancel()

    fun closeNotice()

    /** What is wrong with the recording. It goes on. */
    fun closeProblem()
}

/**
 * The stone and what opens from it, as windows over everything else that never take the focus. Only draws and places.
 * While someone speaks, the panel draws the stone, and the round one's window waits unseen in its place.
 */
class Bubble(private val host: Host, private val settings: Settings, private val actions: BubbleActions) {
    private val context = host.context
    private val windows = context.getSystemService(WindowManager::class.java)
    private val accessibility = context.getSystemService(AccessibilityManager::class.java)
    private var look = Look(context)
    private var motion = StoneMotion(look)
    private var stone = createStone()
    private var stoneWindow = StoneWindow()

    /** The round stone's place, without the room to move that its window has. */
    private val stoneAt = Point()

    /** Where it is on its way to. Null while that isn't a place of its own. */
    private var goal: Point? = null
    private val stoneSize: Int
        get() = look.dp(STONE_VIEW_DP)
    private var live: LivePanel? = null
    private var panel: Panel? = null
    private var sliding: ValueAnimator? = null
    private var added = false
    private var leaving = false
    private var tappedAt = 0L

    var state: BubbleState = BubbleState.Rest
        private set

    /** Where the keyboard begins, if there is one. */
    private var keyboardTop: Int? = null
    private var fieldFocused = false

    /** While the Sooth keyboard is open. Setting it again also follows one that moved. */
    var dock: Dock? = null
        set(value) {
            // What is known of the keyboard is about the one that closes, unless the next is there already.
            val closing = field?.takeIf { value == null }
            if (closing != null) keyboardTop = keyboardTop?.takeIf { it < closing.startsAt }
            field = value
            // Its windows went with the keyboard that they belong to.
            if (value != null && !added && !host.floats) recreate()
            typingChanged()
        }
    private var hidden = false

    /** At rest it is only there for someone who types: with a field for words in use and the keyboard open. */
    private val wanted: Boolean
        get() = state !is BubbleState.Rest || typing && (!hidden || dock != null)
    private val typing: Boolean
        get() = fieldFocused && (keyboardTop != null || dock != null)
    private val showsWords: Boolean
        get() = (state as? BubbleState.Recording)?.showsWords != false
    private val size: Size
        get() = if (showsWords) settings.size else Size.MINIMAL
    private val menuOpen: Boolean
        get() = state.notice?.isMenu == true

    fun show(next: BubbleState) {
        val old = state
        state = next
        val stays = old is BubbleState.Recording && next is BubbleState.Recording ||
            old is BubbleState.Waiting && next is BubbleState.Waiting ||
            old is BubbleState.Noticing && next is BubbleState.Noticing && old.notice === next.notice
        if (stays) {
            val problem = (next as? BubbleState.Recording)?.problem
            val isNew = problem != (old as? BubbleState.Recording)?.problem
            if (isNew) say(problem)
            update()
            val turnsMenu = next.notice !== old.notice
            if (turnsMenu) {
                closePanel()
                openNotice()
                say(next.notice?.labels)
            }
            if (isNew || turnsMenu) place()
            return
        }
        closePanels()
        describe()
        openPanel()
        update()
        place()
        // Only a stone that is on the screen can say something.
        announce(old)
    }

    private fun update() {
        val state = state
        val expression = when (state) {
            BubbleState.Rest -> Expression.REST
            is BubbleState.Noticing -> if (state.notice.learned != null) Expression.LEARNING else Expression.REST
            is BubbleState.Recording -> Expression.LISTENING
            // It chews when the panel says that all is eaten.
            BubbleState.Waiting -> if (motion.expression == Expression.EATING) Expression.EATING else Expression.CHEWING
            BubbleState.Done -> Expression.WRITTEN
        }
        stone.expression = expression
        live?.stone?.expression = expression
        if (state is BubbleState.Recording) {
            val size = size
            live?.takeIf { it.size != size }?.let {
                it.size = size
                place()
            }
            live?.show(state)
        }
    }

    fun level(level: Float) {
        motion.level = level
    }

    fun fieldFocused(focused: Boolean) {
        if (fieldFocused == focused) return
        fieldFocused = focused
        typingChanged()
    }

    fun keyboard(top: Int?) {
        if (keyboardTop == top) return
        keyboardTop = top
        typingChanged()
    }

    /** The menu goes with the stone it belongs to. What has something to tell stays. */
    private fun typingChanged() {
        if (!typing && menuOpen) actions.closeNotice() else place()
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
        if (menuOpen) actions.closeNotice()
        remove()
        // Known again in a moment. On the turned screen it would push the stone somewhere else.
        keyboardTop = null
        look = Look(context)
        motion = StoneMotion(look)
        // It was long already.
        if (state is BubbleState.Recording) motion.stretch = 1f
        stone = createStone()
        stoneWindow = StoneWindow()
        describe()
        openPanel()
        update()
        place()
    }

    fun remove() {
        sliding?.cancel()
        stone.animate().cancel()
        removeLive()
        panel?.takeIf { it.parent != null }?.let(windows::removeViewImmediate)
        panel = null
        if (added) windows.removeViewImmediate(stoneWindow)
        added = false
        leaving = false
    }

    /** For tests: the middle of each thing that can be tapped now. */
    fun targets(): Map<String, Pair<Int, Int>> {
        val views = mutableMapOf<String, View>()
        val live = live
        if (live != null && !live.closing) views += live.targets() else if (added && !leaving) views["stone"] = stone
        (panel as? NoticePanel)?.let { views += it.targets() }
        return views.mapValues { (_, view) ->
            val at = IntArray(2).also(view::getLocationOnScreen)
            at[0] + view.width / 2 to at[1] + view.height / 2
        }
    }

    private fun createStone() = Stone(context, look, motion).apply {
        contentDescription = context.getString(R.string.stone_start)
        setOnClickListener { once(actions::start) }
        setOnLongClickListener {
            val atRest = state is BubbleState.Rest && typing
            if (atRest) actions.openMenu()
            atRest
        }
        var held = false
        val hold = Runnable { held = performLongClick() }
        setOnTouchListener { _, event ->
            val moved = drag.follow(event)
            if (event.actionMasked == MotionEvent.ACTION_DOWN) {
                held = false
                postDelayed(hold, ViewConfiguration.getLongPressTimeout().toLong())
            } else if (event.actionMasked != MotionEvent.ACTION_MOVE || drag.beyondSlop(event)) {
                removeCallbacks(hold)
            }
            val lifted = event.actionMasked == MotionEvent.ACTION_UP
            if (lifted && !moved && !held && !drag.beyondSlop(event)) performClick()
            true
        }
        accessibilityDelegate = AsButton
        addOnLayoutChangeListener(KeepsGestures)
    }

    /** Holds the stone, with room above it that lets touches through. */
    private inner class StoneWindow : FrameLayout(context) {
        private val headroom = look.dp(HEADROOM_DP)
        private val at = layoutParams("Sooth", stoneSize, headroom + stoneSize)

        init {
            clipChildren = false
            addView(stone, FrameLayout.LayoutParams(stoneSize, stoneSize, Gravity.BOTTOM))
        }

        fun place() = at.apply {
            x = stoneAt.x
            y = stoneAt.y - headroom
        }

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            rootSurfaceControl?.setTouchableRegion(Region(0, headroom, stoneSize, headroom + stoneSize))
        }
    }

    private val drag = Drag()

    private fun once(act: () -> Unit) {
        if (tappedJustNow()) return
        tappedAt = SystemClock.uptimeMillis()
        act()
    }

    private fun tappedJustNow() = SystemClock.uptimeMillis() - tappedAt < DOUBLE_TAP_MS

    private val liveActions = object : LivePanel.Actions {
        override fun cancel() = once {
            // Thrown away, whatever is still waiting from before.
            closeLive(eat = false)
            actions.cancel()
        }

        override fun finish() = once(actions::finish)

        override fun closeProblem() = actions.closeProblem()

        override fun openMenu() {
            if (typing) actions.openMenu()
        }

        override fun nextSize() {
            if (menuOpen) return actions.closeNotice()
            if (tappedJustNow()) return
            if (!showsWords) return openMenu()
            val size = settings.size.next
            settings.size = size
            update()
            say(
                context.getString(
                    when (size) {
                        Size.MINIMAL -> R.string.size_minimal
                        Size.SMALL -> R.string.size_small
                        Size.FULL -> R.string.size_full
                    },
                ),
            )
        }

        override fun drag(event: MotionEvent) = drag.follow(event)

        override fun closed() = landed()
    }

    private fun describe() {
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
                state is BubbleState.Noticing -> state.notice.text ?: state.notice.labels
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
        if (state is BubbleState.Recording) {
            removeLive()
            live = LivePanel(context, look, motion, liveActions).also { it.size = size }
        }
        openNotice()
    }

    private fun openNotice() {
        panel = state.notice?.let { NoticePanel(context, look, it, actions::closeNotice) }
    }

    private fun closeLive(eat: Boolean) {
        val closing = live?.takeIf { !it.closing } ?: return
        // It had no place yet.
        if (closing.parent == null) return removeLive()
        makeUntouchable(closing)
        closing.close(eat)
    }

    /** The long stone is round again, and in the round one's place. */
    private fun landed() {
        val old = live?.takeIf { it.closing } ?: return
        // It fades out instead, and [remove] takes it away.
        if (leaving) return
        stone.alpha = 1f
        stone.onceDrawn {
            if (live !== old || leaving) return@onceDrawn
            removeLive()
        }
    }

    private fun removeLive() {
        val old = live ?: return
        live = null
        old.animate().cancel()
        if (old.parent != null) windows.removeViewImmediate(old)
    }

    private fun View.onceDrawn(act: () -> Unit) {
        viewTreeObserver.registerFrameCommitCallback { post(act) }
        invalidate()
    }

    private fun makeUntouchable(window: View) {
        val at = window.layoutParams as LayoutParams
        at.flags = at.flags or LayoutParams.FLAG_NOT_TOUCHABLE
        windows.updateViewLayout(window, at)
    }

    private fun closePanels() {
        closeLive(eat = state is BubbleState.Waiting)
        closePanel()
    }

    private fun closePanel() {
        val closing = panel ?: return
        panel = null
        // A touch on its way out would land on a button that no longer means anything.
        closing.isEnabled = false
        if (closing.parent == null) return
        makeUntouchable(closing)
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
        val aboveKeyboard = keyboardTop?.takeIf { dock == null }?.minus(margin) ?: return free
        val needed = if (panel == null) stoneSize else look.dp(ROOM_DP)
        if (aboveKeyboard - free.top >= needed) free.bottom = minOf(free.bottom, aboveKeyboard)
        return free
    }

    private fun place() {
        val dock = dock
        if (!wanted || dock == null && !host.floats) return leave()
        val docked = dock?.middle
        // It tells when it has a place.
        if (dock != null && docked == null) return
        val free = free()
        val spot = settings.spot(landscape())
        val side = if (docked != null) Side.MIDDLE else if (spot.right) Side.RIGHT else Side.LEFT
        val x = when (side) {
            Side.LEFT -> free.left
            Side.MIDDLE -> free.centerX() - stoneSize / 2
            Side.RIGHT -> free.right - stoneSize
        }
        // A keyboard that closes under an open panel leaves both where they are.
        val recording = state as? BubbleState.Recording
        // Otherwise he stays where someone put him, and shows as many words as fit above him there.
        val hasProblem = recording?.problem != null && size != Size.MINIMAL
        val above = if (hasProblem) look.px(AROUND_PROBLEM_DP) + PROBLEM_LINES * look.sp(PROBLEM_TEXT_SP) else 0f
        val top = free.top + above.roundToInt()
        val lowest = maxOf(free.top, free.bottom - stoneSize)
        val open = recording != null || panel != null
        val stays = goal?.takeIf { added && open && it.y in top..lowest && it.x == x }
        val y = if (docked != null) {
            docked - stoneSize / 2
        } else if (stays != null) {
            stays.y
        } else {
            val whole = (windows.currentWindowMetrics.bounds.height() - stoneSize) * spot.height
            whole.roundToInt().coerceIn(minOf(top, lowest), lowest)
        }
        goal = Point(x, y).takeIf { dock == null }
        if (live == null) motion.side = side
        if (added) slideTo(x, y) else addStone(x, y)
        stay()
        placeLive(free, side, x, y)
        placePanel(free, side, x, y)
    }

    /** Its window goes up and down with the round stone's, which is at its bottom. */
    private fun placeLive(free: Rect, side: Side, x: Int, y: Int) {
        val live = live ?: return
        val bounds = windows.currentWindowMetrics.bounds
        val height = (bounds.height() * LIVE_PART_OF_SCREEN).roundToInt()
        val inWindow = Rect(free).apply { offset(0, height - stoneSize - y) }
        inWindow.top = maxOf(0, inWindow.top)
        live.place(inWindow, side, x, height - stoneSize)
        if (live.parent != null) return
        val at = layoutParams("Sooth panel", bounds.width(), height)
        at.y = liveTop(height)
        at.fitInsetsTypes = 0
        windows.addView(live, at)
        live.onceDrawn {
            if (this.live !== live) return@onceDrawn
            stone.animate().cancel()
            if (!live.closing) stone.alpha = 0f
        }
    }

    private fun liveTop(height: Int) = stoneAt.y + stoneSize - height

    private fun addStone(x: Int, y: Int) {
        stoneAt.set(x, y)
        stone.alpha = 0f
        windows.addView(stoneWindow, stoneWindow.place())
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
        // With a new panel it isn't the stone that fades in, and its fade out ends with everything removed.
        stone.animate().cancel()
        fade(1f)
        landed()
    }

    /** Takes the place of the fade before it, and of what was to happen after that. */
    private fun fade(alpha: Float) = (live ?: stone).animate().alpha(alpha).setStartDelay(0).withEndAction(null)
        .setDuration(MORPH_MS).setInterpolator(MORPH)

    private fun placePanel(free: Rect, side: Side, stoneX: Int, stoneY: Int) {
        val panel = panel ?: return
        val gap = look.dp(GAP_DP)
        val recording = state is BubbleState.Recording
        val length = if (recording) look.dp(LONG_VIEW_DP) else stoneSize
        val room = free.width() - if (side == Side.MIDDLE) 0 else length + gap
        val notice = state.notice
        panel.measure(
            View.MeasureSpec.makeMeasureSpec(
                minOf(look.dp(PANEL_DP), room),
                if (notice?.isMenu == true) View.MeasureSpec.AT_MOST else View.MeasureSpec.EXACTLY,
            ),
            View.MeasureSpec.makeMeasureSpec(free.height(), View.MeasureSpec.AT_MOST),
        )
        val width = panel.measuredWidth
        val at = panel.layoutParams as? LayoutParams ?: layoutParams("Sooth panel", width, 0)
        at.width = width
        at.height = panel.measuredHeight
        val bottom = free.bottom - if (notice?.copied == true) look.dp(CLIPBOARD_PREVIEW_DP) else 0
        val above = stoneY - gap - at.height
        val below = stoneY + stoneSize + gap
        // The long stone has the words beside it, which it only covers where there is no other room.
        val beside = side != Side.MIDDLE && !(recording && (above >= free.top || below + at.height <= bottom))
        val past = if (beside) length + gap else 0
        at.x = when (side) {
            Side.LEFT -> stoneX + past
            Side.MIDDLE -> stoneX + (stoneSize - width) / 2
            Side.RIGHT -> stoneX + stoneSize - past - width
        }
        val y = when {
            beside -> stoneY + (stoneSize - at.height) / 2
            above >= free.top -> above
            else -> below
        }
        at.y = y.coerceIn(free.top, maxOf(free.top, bottom - at.height))
        if (panel.parent != null) return windows.updateViewLayout(panel, at)
        windows.addView(panel, at)
        panel.pivotX = when (side) {
            Side.LEFT -> 0f
            Side.MIDDLE -> width / 2f
            Side.RIGHT -> width.toFloat()
        }
        panel.pivotY = (stoneY + stoneSize / 2f - at.y).coerceIn(0f, at.height.toFloat())
        panel.alpha = 0f
        panel.scaleX = SHUT
        panel.scaleY = SHUT
        // What it learned shows once the stone gets it.
        val delay = if (notice?.learned != null && look.moves) GETS_MS else 0
        panel.animate().alpha(1f).scaleX(1f).scaleY(1f).setStartDelay(delay)
            .setDuration(MORPH_MS).setInterpolator(MORPH)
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
        stoneAt.set(x, y)
        windows.updateViewLayout(stoneWindow, stoneWindow.place())
        val live = live?.takeIf { it.parent != null } ?: return
        val at = live.layoutParams as LayoutParams
        at.y = liveTop(at.height)
        windows.updateViewLayout(live, at)
    }

    private fun layoutParams(name: String, width: Int, height: Int) = LayoutParams(
        width, height, host.windowType,
        LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_LAYOUT_IN_SCREEN or LayoutParams.FLAG_LAYOUT_NO_LIMITS,
        PixelFormat.TRANSLUCENT,
    ).apply {
        @Suppress("RtlHardcoded")
        gravity = Gravity.LEFT or Gravity.TOP
        layoutInDisplayCutoutMode = LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        title = name
        token = host.windowToken
    }

    /** Moves the stone with the finger, and lets it go to the nearer edge. In a dock it stays. */
    private inner class Drag {
        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private var downX = 0f
        private var downY = 0f
        private var fromX = 0
        private var fromY = 0
        private var dragging = false

        fun beyondSlop(event: MotionEvent) = hypot(event.rawX - downX, event.rawY - downY) > slop

        /** True when the touch is one that moves the stone. */
        fun follow(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    fromX = stoneAt.x
                    fromY = stoneAt.y
                    dragging = false
                }
                MotionEvent.ACTION_MOVE -> {
                    // While a notice is open the stone stays where it was tapped.
                    if (panel == null && dock == null && beyondSlop(event)) dragging = true
                    if (dragging) {
                        val x = fromX + (event.rawX - downX).roundToInt()
                        val y = fromY + (event.rawY - downY).roundToInt()
                        sliding?.cancel()
                        moveStone(x, y)
                        live?.carry(x)
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (dragging) {
                    dragging = false
                    drop()
                    return true
                }
            }
            return dragging
        }

        private fun drop() {
            val bounds = windows.currentWindowMetrics.bounds
            val height = stoneAt.y.toFloat() / (bounds.height() - stoneSize)
            val middle = live?.middle(stoneAt.x) ?: (stoneAt.x + stoneSize / 2)
            goal = null
            val spot = Spot(middle > bounds.width() / 2, height.coerceIn(0f, 1f))
            // A dock may have opened under the finger.
            if (dock == null) settings.rememberSpot(landscape(), spot)
            place()
        }
    }

    /** How long a notice stays, which is longer for people who told Android that they need it. */
    fun noticeMs(notice: Notice): Int {
        val controls = if (notice.actions.isEmpty()) 0 else AccessibilityManager.FLAG_CONTENT_CONTROLS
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
