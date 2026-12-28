package build.seer.sooth

import android.content.Context
import androidx.core.content.edit

/** Where the bubble rests, as a part of the free height so that it survives another screen size. */
data class Spot(val right: Boolean, val height: Float)

class Settings(context: Context, private val onChange: () -> Unit) {
    private val preferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var bubbleShown: Boolean
        get() = preferences.getBoolean("bubble_shown", true)
        set(value) {
            preferences.edit { putBoolean("bubble_shown", value) }
            onChange()
        }

    /** Parts of the app's set-up that the person doesn't want. */
    val skippedSteps: Set<String>
        get() = preferences.getStringSet("skipped_steps", null).orEmpty()

    fun skipStep(step: String) {
        preferences.edit { putStringSet("skipped_steps", skippedSteps + step) }
        onChange()
    }

    fun spot(landscape: Boolean): Spot {
        val prefix = prefix(landscape)
        return Spot(preferences.getBoolean("${prefix}_right", true), preferences.getFloat("${prefix}_height", 0.45f))
    }

    fun rememberSpot(landscape: Boolean, spot: Spot) = preferences.edit {
        val prefix = prefix(landscape)
        putBoolean("${prefix}_right", spot.right)
        putFloat("${prefix}_height", spot.height)
    }

    private fun prefix(landscape: Boolean) = if (landscape) "landscape" else "portrait"
}
