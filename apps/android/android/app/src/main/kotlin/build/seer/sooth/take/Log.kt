package build.seer.sooth.take

import android.util.Log

const val LOG_TAG = "Sooth"

/** Only the type: a message can have words, a token or a server's answer in it. */
fun logFailure(what: String, error: Throwable) {
    val at = error.stackTrace.firstOrNull { it.className.startsWith("build.seer.sooth") }
    Log.w(LOG_TAG, "$what failed: ${error.javaClass.name} at $at")
}
