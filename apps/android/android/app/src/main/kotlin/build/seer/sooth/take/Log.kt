package build.seer.sooth.take

import android.util.Log

const val LOG_TAG = "Sooth"

/** Also gets every failure that is logged. */
@Volatile
var keepFailure: (String) -> Unit = {}

/** Only the type: a message can have words, a token or a server's answer in it. */
fun logFailure(what: String, error: Throwable) {
    val at = error.stackTrace.firstOrNull { it.className.startsWith("build.seer.sooth") }
    val failure = "$what failed: ${error.javaClass.name} at $at"
    Log.w(LOG_TAG, failure)
    keepFailure(failure)
}
