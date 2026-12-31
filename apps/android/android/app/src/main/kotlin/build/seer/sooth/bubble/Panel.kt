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

/** What happened, and at most one thing to do about it. Without a text it is the stone's menu. */
class Notice(val text: String?, val action: Action? = null, val copied: Boolean = false, val learned: List<Learned>? = null) {
    class Action(val label: String, val run: () -> Unit)
    class Learned(val word: String, val undo: () -> Unit)

    val isMenu = text == null
}

@SuppressLint("ViewConstructor")
class NoticePanel(context: Context, look: Look, notice: Notice, onAction: () -> Unit) : Panel(context, look) {
    init {
        val padding = look.dp(PADDING_DP)
        if (notice.text != null) {
            addView(
                look.text(17f).apply {
                    text = notice.text
                    breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED
                    setLineSpacing(0f, 1.15f)
                },
                LayoutParams(-1, -2).apply { setMargins(padding, padding, padding, padding) },
            )
        }
        if (notice.action != null) {
            val button = Button(context, null, 0).apply {
                text = notice.action.label
                typeface = if (notice.isMenu) look.plain else look.strong
                isAllCaps = false
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
                setTextColor(look.onStone)
                background = if (notice.isMenu) null else GradientDrawable().apply {
                    setColor(look.stone)
                    cornerRadius = look.px(BUTTON_DP)
                }
                gravity = Gravity.CENTER
                minHeight = look.dp(BUTTON_DP)
                setPadding(look.dp(22f), 0, look.dp(22f), 0)
                setOnClickListener {
                    onAction()
                    notice.action.run()
                }
            }
            addView(
                button,
                LayoutParams(-2, -2).apply { if (!notice.isMenu) setMargins(padding, 0, padding, padding) },
            )
        }
    }
}
