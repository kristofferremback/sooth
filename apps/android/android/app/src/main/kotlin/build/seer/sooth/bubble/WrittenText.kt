package build.seer.sooth.bubble

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.text.SpannableString
import android.text.Spanned
import android.text.TextPaint
import android.text.style.CharacterStyle
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.TabStopSpan
import android.text.style.UpdateAppearance
import android.view.MotionEvent
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

private const val APPEAR_MS = 320L
private const val SIDE_DP = 18f
private const val LIST_DP = 24f
private val LIST_ITEM = Regex("""^\s*(-|\d+\.) """)

/** The text as it would be typed now. It follows the end unless someone has scrolled up. */
@SuppressLint("ViewConstructor")
class WrittenText(context: Context, private val look: Look, onTap: () -> Unit) : ScrollView(context) {
    private val lines = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(look.dp(SIDE_DP), look.dp(SIDE_DP), look.dp(SIDE_DP), look.dp(10f))
        // Not one big button for TalkBack, which has the mouth for that, but lines to read.
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        setOnClickListener { onTap() }
    }
    private var shown = ""
    private var following = true
    private var touched = false

    init {
        isFillViewport = true
        isVerticalScrollBarEnabled = false
        overScrollMode = OVER_SCROLL_NEVER
        isVerticalFadingEdgeEnabled = true
        setFadingEdgeLength(look.dp(22f))
        addView(lines)
    }

    fun show(text: String) {
        if (text == shown) return
        shown = text
        val parts = text.split('\n')
        val written = parts.indices.filter { parts[it].isNotBlank() }
        for ((i, part) in written.withIndex()) {
            val view = lines.getChildAt(i) as TextView? ?: look.text(16.5f).also(lines::addView)
            val gap = if (i == 0) 0f else if (written[i - 1] == part - 1) 3f else 10f
            view.setPadding(0, look.dp(gap), 0, 0)
            write(view, parts[part])
        }
        if (lines.childCount > written.size) lines.removeViews(written.size, lines.childCount - written.size)
    }

    private fun write(view: TextView, line: String) {
        val marker = LIST_ITEM.find(line)?.value?.trim()
        // The tab makes every item begin at the same place.
        val shown = if (marker == null) line else "$marker\t${line.trimStart().drop(marker.length + 1)}"
        val old = view.text.toString()
        if (old == shown) return
        val text = SpannableString(shown)
        if (marker != null) {
            val hang = maxOf(look.dp(LIST_DP), view.paint.measureText("$marker ").toInt())
            text.setSpan(LeadingMarginSpan.Standard(0, hang), 0, shown.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            text.setSpan(TabStopSpan.Standard(hang), 0, shown.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            text.setSpan(ForegroundColorSpan(look.quiet), 0, marker.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        val from = shown.commonPrefixWith(old).length
        if (from < shown.length && look.moves) {
            val appearing = Appearing()
            text.setSpan(appearing, from, shown.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            ValueAnimator.ofFloat(0f, 1f).setDuration(APPEAR_MS).apply {
                addUpdateListener {
                    appearing.part = it.animatedFraction
                    view.invalidate()
                }
                start()
            }
        }
        view.text = text
    }

    private class Appearing : CharacterStyle(), UpdateAppearance {
        var part = 0f

        override fun updateDrawState(paint: TextPaint) {
            paint.alpha = (paint.alpha * part).toInt()
        }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) touched = true
        return super.dispatchTouchEvent(event)
    }

    override fun onScrollChanged(left: Int, top: Int, oldLeft: Int, oldTop: Int) {
        super.onScrollChanged(left, top, oldLeft, oldTop)
        if (touched) following = !canScrollVertically(1)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val at = scrollY
        super.onLayout(changed, left, top, right, bottom)
        if (!following) return
        touched = false
        val end = maxOf(0, lines.height - height)
        if (look.moves && at > 0) smoothScrollTo(0, end) else scrollTo(0, end)
    }
}
