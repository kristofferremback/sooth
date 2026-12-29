package build.seer.sooth.bubble

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import android.view.ViewOutlineProvider
import android.view.animation.AnimationUtils
import androidx.core.graphics.ColorUtils
import build.seer.sooth.R

private const val APPEAR_MS = 380f
private const val STAGGER_MS = 70f
private const val STAGGERED = 6
private const val CHANGE_MS = 400f
private const val GLIDE_MS = 190f
private const val FADE_DP = 36f
private const val FADE_AT_END = 0.4f

/** One line of words that glides along as they come. */
@SuppressLint("ViewConstructor")
class WordLine(context: Context, private val look: Look) : View(context) {
    private class Word(val index: Int, var text: String, var width: Float) {
        var left = 0f
        var settled = false
        var tidied = false

        /** Each goes from 0 to 1. Below 0 it waits for its turn. */
        var shown = 0f
        var sure = 0f
        var gone = 0f
    }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
        typeface = look.said
        textSize = look.sp(16.5f)
    }
    private val space = paint.measureText(" ")
    private val listening = context.getString(R.string.listening)
    private val words = ArrayList<Word>()
    private var glided = 0f
    private var steppedAt = 0L

    /** Words that are in the text above the line leave it. */
    var leavesTidied = false
        set(value) {
            field = value
            invalidate()
        }

    /** Whether to say that it hears, as long as there are no words. */
    var hint = true
        set(value) {
            field = value
            invalidate()
        }

    init {
        clipToOutline = true
        outlineProvider = ViewOutlineProvider.BOUNDS
        isHorizontalFadingEdgeEnabled = true
        setFadingEdgeLength(look.dp(FADE_DP))
        // Heard already by whoever says them, and TalkBack would talk into the microphone.
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun getLeftFadingEdgeStrength() = (glided / look.px(FADE_DP)).coerceIn(0f, 1f)

    override fun getRightFadingEdgeStrength() = if (words.isEmpty()) 0f else FADE_AT_END

    fun show(latest: List<LineWord>) {
        val first = latest.firstOrNull()?.index ?: 0
        val end = latest.lastOrNull()?.index ?: -1
        words.removeAll { it.index < first || it.index > end }
        // A guess with fewer words brings back older ones, which have long glided out.
        val next = latest.dropWhile { it.index < (words.firstOrNull()?.index ?: 0) }
        var left = words.firstOrNull()?.left ?: 0f
        if (words.isEmpty()) glided = 0f
        val known = words.size
        for ((i, new) in next.withIndex()) {
            val word = words.getOrNull(i) ?: Word(new.index, "", 0f).also {
                it.shown = -(i - maxOf(known, next.size - STAGGERED)).coerceAtLeast(0) * STAGGER_MS / APPEAR_MS
                words += it
            }
            if (word.text != new.text) {
                word.text = new.text
                word.width = paint.measureText(new.text)
            }
            word.settled = new.settled
            word.tidied = new.tidied
            word.left = left
            left += word.width + space
        }
        // Many at once, as after a lost connection: only the last of them glide in.
        if (width > 0) glided = maxOf(glided, goal() - width)
        invalidate()
    }

    /** Shows everything as it will be in the end. */
    fun settle() {
        for (word in words) step(word, Float.MAX_VALUE)
        glided = maxOf(glided, goal())
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) = settle()

    /** Where the last word is clear of the fade. */
    private fun goal(): Float {
        val last = words.lastOrNull() ?: return 0f
        return maxOf(0f, last.left + last.width + look.px(FADE_DP) * FADE_AT_END / 2 - width)
    }

    private fun step(word: Word, ms: Float): Boolean {
        word.shown = minOf(1f, word.shown + ms / APPEAR_MS)
        val sure = if (word.settled) 1f else 0f
        val gone = if (word.tidied && leavesTidied) 1f else 0f
        val part = ms / CHANGE_MS
        word.sure += (sure - word.sure).coerceIn(-part, part)
        word.gone += (gone - word.gone).coerceIn(-part, part)
        return word.shown < 1f || word.sure != sure || word.gone != gone
    }

    override fun onDraw(canvas: Canvas) {
        val now = AnimationUtils.currentAnimationTimeMillis()
        val ms = (now - steppedAt).coerceAtMost(100)
        steppedAt = now
        var moving = false
        // Never back: a word less leaves a gap, which the next one fills.
        val goal = maxOf(glided, goal())
        if (!look.moves || goal - glided < 0.3f) {
            glided = goal
        } else {
            glided += (goal - glided) * follow(ms, GLIDE_MS)
            moving = true
        }
        val base = (height - paint.ascent() - paint.descent()) / 2
        if (words.isEmpty() && hint) {
            paint.color = look.quiet
            canvas.drawText(listening, 0f, base, paint)
        }
        for (i in words.indices) {
            val word = words[i]
            if (step(word, if (look.moves) ms.toFloat() else Float.MAX_VALUE)) moving = true
            val left = word.left - glided
            if (left + word.width < 0 || left > width) continue
            paint.color = ColorUtils.blendARGB(look.quiet, look.ink, word.sure)
            paint.alpha = (255 * MORPH.getInterpolation(word.shown.coerceIn(0f, 1f)) * (1 - word.gone)).toInt()
            canvas.drawText(word.text, left, base, paint)
        }
        if (moving) postInvalidateOnAnimation()
    }
}
