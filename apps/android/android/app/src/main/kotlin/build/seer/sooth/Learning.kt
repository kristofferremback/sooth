package build.seer.sooth

import android.accessibilityservice.InputMethod
import android.os.SystemClock
import build.seer.sooth.screen.readField
import build.seer.sooth.take.Change
import build.seer.sooth.take.TypedText
import build.seer.sooth.take.logFailure
import java.io.IOException
import java.security.GeneralSecurityException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val LOOK_EVERY_MS = 500L

/** An app may take a moment to show what was typed. */
private const val THERE_WITHIN_MS = 1_500L
private const val LOOK_FOR_MS = 3 * 60_000L

/**
 * Watches the last text that Sooth typed for words that someone corrects, and learns those that no machine could know.
 * The desktop app has its own in learning.ts.
 */
class Learning(
    private val sooth: Sooth,
    private val scope: CoroutineScope,
    private val input: () -> InputMethod?,
    private val learned: (word: String, undo: () -> Unit) -> Unit,
) {
    /** The text that is watched now. */
    @Volatile
    private var watched: Any? = null

    private val allowed: Boolean
        get() = sooth.settings.readScreen && sooth.settings.learns

    /** Until it is sent, the cursor goes somewhere else, or [stop]. */
    fun follow(text: String) {
        stop()
        if (!allowed) return
        val watch = Any()
        watched = watch
        scope.launch(Dispatchers.IO) {
            try {
                if (sooth.canLearn) watch(text) { watched === watch }
            } catch (error: RuntimeException) {
                logFailure("Watching a text", error)
            }
        }
    }

    fun stop() {
        watched = null
    }

    private suspend fun watch(text: String, goesOn: () -> Boolean) {
        val startedAt = SystemClock.elapsedRealtime()
        var typed: TypedText? = null
        while (true) {
            val field = input().readField()
            val ms = SystemClock.elapsedRealtime() - startedAt
            if (!allowed) return
            val over = ms > LOOK_FOR_MS || !goesOn()
            if (typed != null) {
                val changes = if (over || field == null) null else typed.look(field, ms)
                for (change in changes ?: typed.left()) scope.launch { learn(change) }
                if (changes == null) return
            } else {
                typed = field?.let { TypedText.find(text, it) }
                if (typed == null && (over || ms > THERE_WITHIN_MS)) return
            }
            delay(LOOK_EVERY_MS)
        }
    }

    // They already have what they wrote, so nobody has to hear about what goes wrong here.
    private suspend fun learn(change: Change) = trying("Learning a word") {
        val (word, forget) = sooth.learn(change) ?: return@trying
        learned(word) { scope.launch { trying("Forgetting a word") { forget() } } }
    }

    private inline fun trying(what: String, work: () -> Unit) {
        try {
            work()
        } catch (error: IOException) {
            logFailure(what, error)
        } catch (error: GeneralSecurityException) {
            logFailure(what, error)
        }
    }
}
