package build.seer.sooth

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.core.content.edit
import build.seer.sooth.take.Credentials
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** What the server takes at once, and for one of them. */
private const val EVENTS_AT_ONCE = 20
private const val DETAIL_MAX = 6_000

/** The first failures tell the most, so when it is full there is no room for later ones. */
private const val FILE_MAX = 256 * 1024L
private const val CAUSES = 5
private const val FRAMES = 25

/**
 * What went wrong on this phone, kept until the server has it. Only ever kinds of errors, places in the code and what
 * Android says about the process: the message of an error can have words or a token in it.
 */
class Diagnostics(
    private val file: File,
    private val http: OkHttpClient,
    private val origin: String,
    private val credentials: Credentials,
    private val scope: CoroutineScope,
    /** The build of the app, and the phone. */
    private val app: String,
    private val phone: String,
) {
    @Serializable
    private data class Event(val at: Long, val kind: String, val detail: String)

    @Serializable
    private data class Report(val app: String, val phone: String, val events: List<Event>)

    private val sending = Mutex()

    /** On the disk when this returns, as the process may be about to die. */
    fun keep(kind: String, detail: String, at: Long = System.currentTimeMillis()) {
        val line = Json.encodeToString(Event(at, kind, detail.take(DETAIL_MAX))) + "\n"
        synchronized(this) {
            try {
                if (file.length() < FILE_MAX) file.appendText(line)
            } catch (_: IOException) {
                // A full disk. There is nobody left to tell.
            }
        }
    }

    fun note(kind: String, detail: String) {
        keep(kind, detail)
        send()
    }

    /** What can't be sent now is sent with the next event, connection or start. */
    fun send() = scope.launch(Dispatchers.IO) {
        sending.withLock {
            try {
                while (true) {
                    val token = credentials.signedIn?.token ?: break
                    val lines = lines().take(EVENTS_AT_ONCE)
                    if (lines.isEmpty() || !post(token, lines)) break
                    drop(lines.size)
                }
            } catch (_: Exception) {
                // Mostly that there is no connection. A note about it would only bring it back here.
            }
        }
    }

    private fun post(token: String, lines: List<String>): Boolean {
        // The process may have died in the middle of the last one.
        val events = lines.mapNotNull { runCatching { Json.decodeFromString<Event>(it) }.getOrNull() }
        if (events.isEmpty()) return true
        val body = Json.encodeToString(Report(app, phone, events)).toRequestBody("application/json".toMediaType())
        val request = Request.Builder().url("$origin/api/diagnostics").header("authorization", "Bearer $token")
        // Refused as it is, it would be in the way of all that comes after it.
        return http.newCall(request.post(body).build()).execute().use { it.isSuccessful || it.code == 400 }
    }

    @Synchronized
    private fun lines(): List<String> = if (file.exists()) file.readLines() else emptyList()

    @Synchronized
    private fun drop(count: Int) {
        val rest = file.readLines().drop(count)
        if (rest.isEmpty()) file.delete() else file.writeText(rest.joinToString("\n", postfix = "\n"))
    }

    fun start(context: Context) {
        keepCrashes()
        scope.launch(Dispatchers.IO) {
            keepExits(context)
            send()
        }
    }

    private fun keepCrashes() {
        val next = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            keep("crash", trace(error))
            next?.uncaughtException(thread, error)
        }
    }

    /** Why Android says that earlier processes have ended. It also knows of those that couldn't tell themselves. */
    private fun keepExits(context: Context) {
        val preferences = context.getSharedPreferences("diagnostics", Context.MODE_PRIVATE)
        val known = preferences.getLong("last_exit", 0)
        val exits = context.getSystemService(ActivityManager::class.java)
            .getHistoricalProcessExitReasons(null, 0, 0).filter { it.timestamp > known }.sortedBy { it.timestamp }
        for (exit in exits) keep("exit", listOf(exit, mainThread(exit)).joinToString("\n"), exit.timestamp)
        exits.lastOrNull()?.let { preferences.edit { putLong("last_exit", it.timestamp) } }
    }

    /** What it was doing when it no longer answered. */
    private fun mainThread(exit: ApplicationExitInfo): String {
        if (exit.reason != ApplicationExitInfo.REASON_ANR) return ""
        return try {
            exit.traceInputStream?.bufferedReader()?.useLines { lines ->
                lines.dropWhile { !it.startsWith("\"main\"") }.takeWhile(String::isNotBlank).joinToString("\n")
            }.orEmpty()
        } catch (_: IOException) {
            ""
        }
    }

    companion object {
        fun of(context: Context, http: OkHttpClient, credentials: Credentials, scope: CoroutineScope) = Diagnostics(
            File(context.filesDir, "diagnostics"), http, BuildConfig.SERVER, credentials, scope,
            BuildConfig.COMMIT, "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}, ${Build.DISPLAY}",
        )
    }
}

private fun trace(error: Throwable): String = generateSequence(error) { it.cause }.take(CAUSES).joinToString("\n") {
    (listOf(it.javaClass.name) + it.stackTrace.take(FRAMES).map { frame -> "  at $frame" }).joinToString("\n")
}
