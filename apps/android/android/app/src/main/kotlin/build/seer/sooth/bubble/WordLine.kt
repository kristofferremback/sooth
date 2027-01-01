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
import kotlin.math.abs

private const val APPEAR_MS = 380f
private const val STAGGER_MS = 70f
private const val STAGGERED = 6
private const val CHANGE_MS = 400f
private const val GLIDE_MS = 190f
private const val SLIDE_MS = 90f
private const val FADE_DP = 36f
private const val FADE_AT_END = 0.4f

/** One line of words that glides along as they come. */
@SuppressLint("ViewConstructor")
class WordLine(context: Context, private val look: Look) : View(context) {
    private class Word {
        var text = ""
        var width = 0f
        var left = 0f

        /** Between it and the next one. */
        var space = 0f
        var settled = false
        var above = false

        /** How far it still is from there. */
        var away = 0f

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
    private var rightToLeft = false
    private val listening = context.getString(R.string.listening)
    private val words = ArrayList<Word>()
    private var glided = 0f
    private var steppedAt = 0L

    /** Whether there is a text above the line, which its words leave for. */
    var hasTextAbove = false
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

    override fun getLeftFadingEdgeStrength() = if (rightToLeft) fadeAtEnd() else fadeAtStart()

    override fun getRightFadingEdgeStrength() = if (rightToLeft) fadeAtStart() else fadeAtEnd()

    private fun fadeAtStart() = ((glided - start()) / look.px(FADE_DP)).coerceIn(0f, 1f)

    private fun fadeAtEnd() = if (words.isEmpty()) 0f else FADE_AT_END

    fun show(next: List<LineWord>, rightToLeft: Boolean) {
        this.rightToLeft = rightToLeft
        val shown = words.toList()
        val start = start()
        val places = takePlaces(shown.map { it.text }, next.map { it.text })
        val known = places.indexOfLast { it != null }
        words.clear()
        for ((i, new) in next.withIndex()) {
            val word = places[i]?.let { shown[it] } ?: Word().also {
                val turn = i - maxOf(known + 1, next.size - STAGGERED)
                it.shown = -turn.coerceAtLeast(0) * STAGGER_MS / APPEAR_MS
                it.sure = if (new.settled) 1f else 0f
                it.gone = if (new.above && hasTextAbove) 1f else 0f
            }
            if (word.text != new.text) {
                word.text = new.text
                word.width = paint.measureText(new.text)
            }
            word.space = if (new.spaced) space else 0f
            word.settled = new.settled
            word.above = new.above
            words += word
        }
        fun widthOf(words: List<Word>) = words.fold(0f) { sum, word -> sum + word.width + word.space }
        var left = start
        // Once the start can't be seen any more, the last word that was there already stays where it is, so that changing
        // the ones before it doesn't move what someone reads. Unless too little is left to read.
        if (known >= 0 && glided > start) {
            left = words[known].left - widthOf(words.take(known))
            val gap = glided + width - left - widthOf(words)
            if (gap > width / 2) left += gap
            left = minOf(left, glided)
        }
        if (known < 0) {
            left = 0f
            glided = 0f
        }
        for ((i, word) in words.withIndex()) {
            if (places[i] != null) word.away += word.left - left
            word.left = left
            left += word.width + word.space
        }
        // Many at once, as after a lost connection: only the last of them glide in.
        if (width > 0) glided = maxOf(glided, goal() - width)
        invalidate()
    }

    private fun start() = words.firstOrNull()?.left ?: 0f

    /** Shows everything as it will be in the end. */
    fun settle() {
        for (word in words) step(word, Long.MAX_VALUE)
        glided = maxOf(glided, goal())
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) = settle()

    /** Where the last word is clear of the fade. */
    private fun goal(): Float {
        val last = words.lastOrNull() ?: return 0f
        return maxOf(0f, last.left + last.width + look.px(FADE_DP) * FADE_AT_END / 2 - width)
    }

    private fun step(word: Word, ms: Long): Boolean {
        word.shown = minOf(1f, word.shown + ms / APPEAR_MS)
        val sure = if (word.settled) 1f else 0f
        val gone = if (word.above && hasTextAbove) 1f else 0f
        val part = ms / CHANGE_MS
        word.sure += (sure - word.sure).coerceIn(-part, part)
        word.gone += (gone - word.gone).coerceIn(-part, part)
        word.away = if (abs(word.away) < 0.3f) 0f else word.away * (1 - follow(ms, SLIDE_MS))
        return word.shown < 1f || word.sure != sure || word.gone != gone || word.away != 0f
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
            if (step(word, if (look.moves) ms else Long.MAX_VALUE)) moving = true
            val left = word.left + word.away - glided
            if (left + word.width < 0 || left > width) continue
            paint.color = ColorUtils.blendARGB(look.quiet, look.ink, word.sure)
            paint.alpha = (255 * MORPH.getInterpolation(word.shown.coerceIn(0f, 1f)) * (1 - word.gone)).toInt()
            canvas.drawText(word.text, if (rightToLeft) width - left - word.width else left, base, paint)
        }
        if (moving) postInvalidateOnAnimation()
    }
}
