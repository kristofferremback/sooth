package build.seer.sooth.bubble

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.LinearLayout
import build.seer.sooth.R

/** For what is said, as it lies above the stone. */
private const val WORDS_ROW_DP = 52f
private const val STONE_ROW_DP = 64f
private const val KEY_DP = 56f
private const val MARGIN_DP = 4f

/** At most. On a phone that someone holds upright the long stone leaves less. */
private const val SPACE_DP = 160f
private const val SPACE_HIGH_DP = 44f

private const val KEYS =
    "M5 6.5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM7 10.5h.01M12 10.5h.01M17 10.5h.01M8.5 14h7"
private const val DELETE = "M9 6h9.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9L3.5 12ZM12 9.8l4.4 4.4M16.4 9.8 12 14.2"
private const val SPACE = "M5 10v3.5h14V10"
private const val ENTER = "M19 6v5a3 3 0 0 1-3 3H5.5M9.5 10l-4 4 4 4"

private const val DELETE_AGAIN_MS = 60L

/** Where the stone lies instead of over the app. */
interface Dock {
    /** Of the whole keyboard, from the top of the screen. */
    val startsAt: Int

    /** The middle of the stone's place, from there too. Null before it has one. */
    val middle: Int?

    /** To the keyboard that was there before. */
    fun leave()
}

/**
 * All there is of the Sooth keyboard: the stone in the middle, room for the words above it, and the few keys that
 * someone who talks still needs, in the corner where keyboards have them.
 */
@SuppressLint("ViewConstructor")
class KeyboardBar(context: Context, private val look: Look, private val actions: Actions) :
    LinearLayout(context), Dock {
    interface Actions {
        fun leave()

        fun delete()

        fun space()

        fun enter()

        fun finishSetUp()

        /** The stone has to follow. */
        fun moved()
    }

    private val finishSetUp = look.text(16f).apply {
        setText(R.string.finish_set_up)
        setTextColor(look.onStone)
        gravity = Gravity.CENTER
        setPadding(look.dp(KEY_DP / 3), 0, look.dp(KEY_DP / 3), 0)
        accessibilityDelegate = AsButton
        setOnClickListener { actions.finishSetUp() }
    }

    private val stoneRow = FrameLayout(context)
    private val space = key(SPACE, R.string.key_space)

    /** False while Android doesn't let the bubble onto the screen. Only the app can change that. */
    var hasStone = true
        set(value) {
            field = value
            finishSetUp.visibility = if (value) GONE else VISIBLE
        }

    override val startsAt: Int
        get() = heightOf(this)
    override val middle: Int?
        get() = if (isLaidOut) heightOf(stoneRow) + stoneRow.height / 2 else null

    override fun leave() = actions.leave()

    private fun heightOf(view: View) = IntArray(2).also(view::getLocationOnScreen)[1]

    var keysOnLeft = false
        set(value) {
            field = value
            layoutDirection = if (value) LAYOUT_DIRECTION_RTL else LAYOUT_DIRECTION_LTR
            // Unlike the other row it doesn't do this by itself, and would leave its key where it is.
            stoneRow.requestLayout()
        }

    init {
        setBackgroundColor(look.ground)
        isForceDarkAllowed = false
        orientation = VERTICAL
        val leave = key(KEYS, R.string.key_leave)
        leave.setOnClickListener { actions.leave() }
        val delete = key(DELETE, R.string.key_delete)
        delete.repeats(actions::delete)
        val enter = key(ENTER, R.string.key_enter)
        enter.setOnClickListener {
            it.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
            actions.enter()
        }
        space.background = GradientDrawable().apply {
            setColor(look.lifted)
            cornerRadius = look.px(SPACE_HIGH_DP / 2)
        }
        space.repeats(actions::space)
        val wordsRow = LinearLayout(context).apply { gravity = Gravity.END }
        for (key in listOf(leave, delete)) wordsRow.addView(key, LayoutParams(look.dp(KEY_DP), -1))
        addView(wordsRow, LayoutParams(-1, look.dp(WORDS_ROW_DP)))
        stoneRow.addView(finishSetUp, FrameLayout.LayoutParams(-2, -1, Gravity.CENTER))
        stoneRow.addView(
            space,
            FrameLayout.LayoutParams(0, look.dp(SPACE_HIGH_DP), Gravity.START or Gravity.CENTER_VERTICAL),
        )
        stoneRow.addView(enter, FrameLayout.LayoutParams(look.dp(KEY_DP), -1, Gravity.END))
        addView(stoneRow, LayoutParams(-1, look.dp(STONE_ROW_DP)))
        addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> post(actions::moved) }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val room = MeasureSpec.getSize(widthMeasureSpec) - paddingLeft - paddingRight - look.dp(LONG_VIEW_DP)
        space.layoutParams.width = (room / 2 - look.dp(MARGIN_DP)).coerceIn(0, look.dp(SPACE_DP))
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    private fun key(icon: String, name: Int) =
        IconButton(context, look, icon, look.quiet).apply { contentDescription = context.getString(name) }

    /** As long as it is held. */
    @SuppressLint("ClickableViewAccessibility")
    private fun View.repeats(act: () -> Unit) {
        val again = object : Runnable {
            override fun run() {
                act()
                postDelayed(this, DELETE_AGAIN_MS)
            }
        }
        setOnClickListener { act() }
        setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    isPressed = true
                    performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                    performClick()
                    postDelayed(again, ViewConfiguration.getLongPressTimeout().toLong())
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    isPressed = false
                    removeCallbacks(again)
                }
            }
            true
        }
    }

    override fun onApplyWindowInsets(insets: WindowInsets): WindowInsets {
        val taken = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        val margin = look.dp(MARGIN_DP)
        setPadding(taken.left + margin, 0, taken.right + margin, taken.bottom)
        return insets
    }
}
