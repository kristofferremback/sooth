package build.seer.sooth.bubble

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily
import android.graphics.text.LineBreaker
import android.text.Layout
import android.util.TypedValue
import android.view.animation.PathInterpolator
import android.widget.TextView
import build.seer.sooth.R
import kotlin.math.roundToInt

const val MORPH_MS = 240L
val MORPH = PathInterpolator(0.3f, 0f, 0.2f, 1f)

/** The values of apps/web/src/tokens.css. */
class Look(private val context: Context) {
    val ground = 0xff05070b.toInt()
    val lifted = 0xff121722.toInt()
    val edge = 0xff2b3549.toInt()
    val ink = 0xffe6e9ef.toInt()
    val quiet = 0xff8f99ac.toInt()
    val stone = 0xff1e3766.toInt()
    val dark = 0xff0b1424.toInt()
    val onStone = 0xfff4f7fc.toInt()

    val plain by lazy { typeface(400) }
    val strong by lazy { typeface(600) }
    val said by lazy { typeface(300, slant = -12) }

    /** False when the system's "remove animations" is on. */
    val moves: Boolean
        get() = ValueAnimator.areAnimatorsEnabled()

    fun dp(value: Float): Int = px(value).roundToInt()

    fun px(value: Float): Float =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics)

    fun sp(value: Float): Float =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, value, context.resources.displayMetrics)

    fun text(sizeSp: Float) = TextView(context).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        setTextColor(ink)
        typeface = plain
        includeFontPadding = false
        breakStrategy = LineBreaker.BREAK_STRATEGY_SIMPLE
        hyphenationFrequency = Layout.HYPHENATION_FREQUENCY_NONE
    }

    private fun typeface(weight: Int, slant: Int = 0): Typeface {
        val font = Font.Builder(context.resources, R.font.commissioner)
            .setFontVariationSettings("'wght' $weight, 'slnt' $slant")
            .setWeight(weight)
            .build()
        return Typeface.CustomFallbackBuilder(FontFamily.Builder(font).build())
            .setSystemFallback("sans-serif")
            .build()
    }
}
