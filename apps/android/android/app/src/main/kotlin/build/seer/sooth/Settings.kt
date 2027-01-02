package build.seer.sooth

import android.content.Context
import android.view.View
import androidx.core.content.edit

/** Where the bubble rests, as a part of the free height so that it survives another screen size. */
data class Spot(val right: Boolean, val height: Float)

/** How much of what is said the bubble shows while recording. */
enum class Size {
    MINIMAL, SMALL, FULL;

    /** What a tap on the mouth or the words leads to. */
    val next: Size
        get() = entries[(ordinal + 1) % entries.size]
}

class Settings(private val context: Context, private val onChange: () -> Unit) {
    private val preferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var bubbleShown: Boolean
        get() = preferences.getBoolean("bubble_shown", true)
        set(value) {
            preferences.edit { putBoolean("bubble_shown", value) }
            onChange()
        }

    /** The Sooth keyboard's. Until someone chooses they are where lines end in the phone's language. */
    var keysOnLeft: Boolean
        get() {
            val direction = context.resources.configuration.layoutDirection
            return preferences.getBoolean("keys_on_left", direction == View.LAYOUT_DIRECTION_RTL)
        }
        set(value) {
            preferences.edit { putBoolean("keys_on_left", value) }
            onChange()
        }

    /** Whether the server may get to know what is on the screen when a take starts. */
    var readScreen: Boolean
        get() = preferences.getBoolean("read_screen", true)
        set(value) {
            preferences.edit { putBoolean("read_screen", value) }
            onChange()
        }

    /** Whether Sooth watches what it typed for words that someone corrects. Only with [readScreen]. */
    var learns: Boolean
        get() = preferences.getBoolean("learns", true)
        set(value) {
            preferences.edit { putBoolean("learns", value) }
            onChange()
        }

    /** Whether someone can say where what they copied goes. */
    var pasteCopied: Boolean
        get() = preferences.getBoolean("paste_copied", false)
        set(value) {
            preferences.edit { putBoolean("paste_copied", value) }
            onChange()
        }

    var size: Size
        get() = Size.entries.find { it.name == preferences.getString("size", null) } ?: Size.SMALL
        set(value) = preferences.edit { putString("size", value.name) }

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
