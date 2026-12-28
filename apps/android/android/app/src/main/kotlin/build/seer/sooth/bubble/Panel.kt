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
private const val LINES = 3
private const val ICON_DP = 28f
private const val ICON_UNITS = 24f

private const val CROSS = "M7 7L17 17M17 7L7 17"
private const val TICK = "M5 12.5L10 17.5L19.5 7"

/** The slab that opens from the stone. */
@SuppressLint("ViewConstructor")
open class Panel(context: Context, protected val look: Look) : LinearLayout(context) {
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

    protected fun text(sizeSp: Float) = TextView(context).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        setTextColor(look.ink)
        typeface = look.plain
        includeFontPadding = false
        breakStrategy = LineBreaker.BREAK_STRATEGY_SIMPLE
        hyphenationFrequency = Layout.HYPHENATION_FREQUENCY_NONE
    }
}

/** The words as they are heard, with a cross and a tick that stay where they are. */
@SuppressLint("ViewConstructor")
class LivePanel(context: Context, look: Look, onCancel: () -> Unit, onFinish: () -> Unit) : Panel(context, look) {
    private val words = text(19f).apply {
        typeface = look.said
        gravity = Gravity.BOTTOM
        setLineSpacing(0f, 1.18f)
        // Heard already by whoever says them, and TalkBack would talk into the microphone.
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val note = text(15f).apply {
        setTextColor(look.quiet)
        maxLines = 2
    }
    val cross = PanelButton(context, look, CROSS, filled = false).apply {
        contentDescription = context.getString(R.string.cancel)
        setOnClickListener { onCancel() }
    }
    val tick = PanelButton(context, look, TICK, filled = true).apply {
        contentDescription = context.getString(R.string.finish)
        setOnClickListener { onFinish() }
    }
    private val area: FrameLayout

    /** The first character shown. It only ever moves to the start of a line, so that no line breaks anew. */
    private var from = 0

    init {
        val padding = look.dp(PADDING_DP)
        area = object : FrameLayout(context) {
            /** The words may be taller than their place: then the oldest lines are above its top. */
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                val free = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
                words.measure(MeasureSpec.makeMeasureSpec(measuredWidth, MeasureSpec.EXACTLY), free)
            }

            override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
                super.onLayout(changed, left, top, right, bottom)
                val end = height - if (note.visibility == VISIBLE) note.measuredHeight + look.dp(6f) else 0
                val start = if (words.measuredHeight <= end) 0 else end - words.measuredHeight
                words.layout(0, start, words.measuredWidth, start + words.measuredHeight)
            }
        }
        area.addView(words)
        area.addView(note, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        val place = LayoutParams(-1, words.lineHeight * LINES)
        place.setMargins(padding, look.dp(16f), padding, look.dp(10f))
        addView(area, place)
        val buttons = LinearLayout(context)
        buttons.addView(cross, LayoutParams(look.dp(BUTTON_DP), look.dp(BUTTON_DP)))
        buttons.addView(View(context), LayoutParams(0, 1, 1f))
        buttons.addView(tick, LayoutParams(look.dp(88f), look.dp(BUTTON_DP)))
        val inset = look.dp(10f)
        addView(buttons, LayoutParams(-1, -2).apply { setMargins(0, 0, inset, inset) })
        show("", "", null)
    }

    /** Large text in a low window leaves room for fewer lines. The buttons always fit. */
    fun fit(height: Int) {
        val rest = look.dp(16f + 10f + BUTTON_DP + 10f)
        area.layoutParams.height = words.lineHeight * ((height - rest) / words.lineHeight).coerceIn(1, LINES)
    }

    fun show(settled: String, partial: String, problem: String?) {
        note.text = problem
        note.visibility = if (problem == null) View.GONE else View.VISIBLE
        val all = if (settled.isEmpty() || partial.isEmpty()) settled + partial else "$settled $partial"
        if (all.isEmpty()) {
            words.text = if (problem == null) context.getString(R.string.listening) else ""
            words.setTextColor(look.quiet)
            return
        }
        words.setTextColor(look.ink)
        if (from > all.length) from = 0
        showWords(all, settled.length)
        val layout = words.layout ?: return
        if (layout.lineCount > 2 * LINES) {
            from += layout.getLineStart(layout.lineCount - LINES)
            showWords(all, settled.length)
        }
    }

    private fun showWords(all: String, settled: Int) {
        val shown = SpannableString(all.substring(from))
        val partialFrom = (settled - from).coerceIn(0, shown.length)
        shown.setSpan(ForegroundColorSpan(look.quiet), partialFrom, shown.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        words.text = shown
    }
}

/** What happened, and at most one thing to do about it. */
class Notice(val text: String, val action: Action? = null, val copied: Boolean = false) {
    class Action(val label: String, val run: () -> Unit)
}

@SuppressLint("ViewConstructor")
class NoticePanel(context: Context, look: Look, notice: Notice, onAction: () -> Unit) : Panel(context, look) {
    init {
        val padding = look.dp(PADDING_DP)
        addView(
            text(17f).apply {
                text = notice.text
                breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED
                setLineSpacing(0f, 1.15f)
            },
            LayoutParams(-1, -2).apply { setMargins(padding, padding, padding, padding) },
        )
        if (notice.action != null) {
            val button = Button(context, null, 0).apply {
                text = notice.action.label
                typeface = look.strong
                isAllCaps = false
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
                setTextColor(look.onStone)
                background = GradientDrawable().apply {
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
            addView(button, LayoutParams(-2, -2).apply { setMargins(padding, 0, padding, padding) })
        }
    }
}

@SuppressLint("ViewConstructor")
class PanelButton(context: Context, look: Look, icon: String, private val filled: Boolean) : View(context) {
    private val icon = PathParser.createPathFromPathData(icon)
    private val scale = look.px(ICON_DP) / ICON_UNITS
    private val pill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.stone }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = if (filled) look.onStone else look.ink
        style = Paint.Style.STROKE
        strokeWidth = 2f
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    init {
        isClickable = true
    }

    override fun getAccessibilityClassName(): CharSequence = Button::class.java.name

    override fun drawableStateChanged() {
        super.drawableStateChanged()
        alpha = if (isPressed) 0.7f else 1f
    }

    override fun onDraw(canvas: Canvas) {
        val radius = height / 2f
        if (filled) canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), radius, radius, pill)
        canvas.translate(width / 2f, height / 2f)
        canvas.scale(scale, scale)
        canvas.translate(-ICON_UNITS / 2, -ICON_UNITS / 2)
        canvas.drawPath(icon, line)
    }
}
