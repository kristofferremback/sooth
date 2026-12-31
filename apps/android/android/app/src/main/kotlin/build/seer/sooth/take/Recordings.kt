package build.seer.sooth.take

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Response

/** An hour of audio is 14 MB. */
private const val AUDIO_WITHIN_MINUTES = 5L

const val GONE = "not_found"

/** It can't be done, for a reason that the app has words for. [problem] is mostly like that of [TakeEvent.Ended]. */
class RefusedException(val problem: Problem) : IOException(problem.code) {
    constructor(code: String, gateway: String? = null) : this(Problem(code, gateway))
}

/** The Ogg Opus file of a recording that the server has. */
suspend fun fetchAudio(server: Server, vault: Vault, id: String): ByteArray {
    val request = server.request("/api/recordings/$id/audio").build()
    val http = server.http.newBuilder().callTimeout(AUDIO_WITHIN_MINUTES, TimeUnit.MINUTES).build()
    val (code, body) = try {
        http.newCall(request).answer()
    } catch (error: IOException) {
        logFailure("Fetching audio", error)
        throw RefusedException(UNREACHABLE)
    }
    return when (code) {
        200 -> withContext(Dispatchers.Default) { vault.open(id, Part.AUDIO, body) }
        401 -> throw RefusedException(UNAUTHORIZED)
        404 -> throw RefusedException(GONE)
        else -> throw RefusedException(FAILED)
    }
}

/** The status and the body. Cancelling hangs up. */
internal suspend fun Call.answer(): Pair<Int, ByteArray> = suspendCancellableCoroutine { waiting ->
    waiting.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = waiting.resumeWithException(e)

        override fun onResponse(call: Call, response: Response) =
            waiting.resumeWith(runCatching { response.use { it.code to it.body!!.bytes() } })
    })
}
