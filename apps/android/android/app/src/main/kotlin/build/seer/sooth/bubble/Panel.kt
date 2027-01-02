package build.seer.sooth.bubble

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import android.graphics.text.LineBreaker
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.graphics.PathParser
import build.seer.sooth.R

private const val PADDING_DP = 18f
private const val CORNER_DP = 24f
private const val BUTTON_DP = 48f

/** So that it is level with the first line. */
private const val CROSS_TOP_DP = 4f

/** The slab that opens from the stone. */
@SuppressLint("ViewConstructor")
open class Panel(context: Context, look: Look) : LinearLayout(context) {
    init {
        orientation = VERTICAL
        val rim = look.dp(1.5f)
        background = GradientDrawable().apply {
            setColor(look.lifted)
            cornerRadius = look.px(CORNER_DP)
            setStroke(rim, look.edge)
        }
        clipToOutline = true
        isForceDarkAllowed = false
    }
}

/** What happened, and what to do about it. Without a text it is the stone's menu. */
class Notice(
    val text: String?,
    val actions: List<Action> = emptyList(),
    val copied: Boolean = false,
    val learned: List<Learned>? = null,
) {
    class Action(val label: String, val run: () -> Unit)
    class Learned(val word: String, val undo: () -> Unit)

    val isMenu = text == null
    val labels: String
        get() = actions.joinToString { it.label }
}

@SuppressLint("ViewConstructor")
class NoticePanel(context: Context, look: Look, notice: Notice, close: () -> Unit) : Panel(context, look) {
    private val cross = IconButton(context, look, CROSS, look.quiet, SMALL_ICON_DP).apply {
        contentDescription = context.getString(R.string.close)
        setOnClickListener { close() }
    }

    init {
        setOnClickListener { close() }
        val padding = look.dp(PADDING_DP)
        if (notice.text != null) {
            val words = look.text(17f).apply {
                text = notice.text
                breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED
                setLineSpacing(0f, 1.15f)
            }
            val side = look.dp(BUTTON_DP)
            val row = LinearLayout(context)
            row.addView(words, LayoutParams(0, -2, 1f).apply { setMargins(padding, padding, 0, padding) })
            row.addView(cross, LayoutParams(side, side).apply { topMargin = look.dp(CROSS_TOP_DP) })
            addView(row, LayoutParams(-1, -2))
        }
        for (action in notice.actions) {
            val button = Button(context, null, 0).apply {
                text = action.label
                typeface = if (notice.isMenu) look.plain else look.strong
                isAllCaps = false
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
                setTextColor(look.onStone)
                background = if (notice.isMenu) null else GradientDrawable().apply {
                    setColor(look.stone)
                    cornerRadius = look.px(BUTTON_DP)
                }
                gravity = if (notice.isMenu) Gravity.START or Gravity.CENTER_VERTICAL else Gravity.CENTER
                minHeight = look.dp(BUTTON_DP)
                setPadding(look.dp(22f), 0, look.dp(22f), 0)
                setOnClickListener {
                    close()
                    action.run()
                }
            }
            addView(
                button,
                if (notice.isMenu) {
                    LayoutParams(-1, -2)
                } else {
                    LayoutParams(-2, -2).apply { setMargins(padding, 0, padding, padding) }
                },
            )
        }
    }

    fun targets(): Map<String, View> = if (cross.isAttachedToWindow) mapOf("close" to cross) else emptyMap()
}
