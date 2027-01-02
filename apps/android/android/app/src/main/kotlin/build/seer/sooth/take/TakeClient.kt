package build.seer.sooth.take

import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

private val RECONNECT_DELAYS_MS = longArrayOf(250, 500, 1_000, 2_000, 4_000)

/** A server that has been away for some two minutes is asked less often, to save the battery. */
private const val PATIENT_AFTER_ATTEMPTS = 30
private const val PATIENT_DELAY_MS = 60_000L

/** The server says something every 5 seconds, so this long without a word means that the connection is dead. */
const val SILENCE_MS = 15_000L

/** OkHttp closes a socket that has 16 MB waiting, which is less than ten minutes of audio. */
private const val MAX_QUEUED_BYTES = 1024 * 1024
private const val QUEUE_CHECK_MS = 50L

const val UNREACHABLE = "unreachable"

/** The server answered, but not with a take or with a reason why not. */
const val FAILED = "failed"
const val UNAUTHORIZED = "unauthorized"
private val FATAL = setOf("bad_message", "no_public_key", "superseded", "free_hour_used", "free_budget_used")

/** Everything heard so far: `settled` won't change any more, `partial` still can. */
data class Words(val settled: String = "", val partial: String = "", val tidied: Tidied? = null)

/** What would be typed now for the first [covers] characters of the settled words. */
data class Tidied(val text: String, val covers: Int)

/** Where to dictate to, and as whom. */
class Server(val http: OkHttpClient, val origin: String, val token: String) {
    fun request(path: String): Request.Builder =
        Request.Builder().url(origin + path).header("authorization", "Bearer $token")
}

/** What keeps a take from getting further. With [gateway], what someone calls it, it is at that and not at Sooth. */
data class Problem(val code: String, val gateway: String? = null)

sealed interface TakeEvent {
    /** The server is there and has the take. */
    data object Connected : TakeEvent

    data class Live(val words: Words) : TakeEvent

    /** It will be tried again. `attempt` starts over when the take gets further than before. */
    data class Interrupted(val attempt: Int, val problem: Problem) : TakeEvent

    /** [own] when someone's own models made it. [languages] are for [AccountSettings.hearLanguages]. */
    data class Result(
        val text: String,
        val raw: String,
        val cleanup: String,
        val own: Boolean,
        val languages: List<String> = emptyList(),
    ) : TakeEvent

    /** Saved, cancelled, or nothing to save when `problem` is null. Otherwise trying again can't help. */
    data class Ended(val problem: Problem?) : TakeEvent
}

/**
 * Sends one take to the server, or to someone's own models and then what they made of it to the server, from the file
 * it is recorded into, and again from where the server needs it whenever the connection drops. The Kotlin side of
 * `TakeClient` in packages/client.
 *
 * [scope] must run one thing at a time: everything here happens on it, and so does [emit].
 */
class TakeClient(
    private val server: Server,
    private val file: TakeFile,
    private val context: TakeContext,
    private val scope: CoroutineScope,
    /** What the phone knows already of the [Wishes.own] that [wishes] may still change. */
    private val ownModels: () -> OwnModels?,
    /**
     * Asked again for every connection, as they may be why the server refused the one before. Throws an [IOException]
     * when they have to be certain, because Sooth's models are to hear it, and can't be.
     */
    private val wishes: suspend (certain: Boolean) -> Wishes,
    /** An earlier process may have told the server about this take. */
    private val resumed: Boolean = false,
    private val silenceMs: Long = SILENCE_MS,
    /** When it isn't saved, the result is the end of it. */
    private val save: Boolean = true,
    private val emit: (TakeEvent) -> Unit,
) {
    private var socket: WebSocket? = null
    private var retry: Job? = null

    /** What a retry does. */
    private var next: () -> Unit = ::connect
    private var relay: Job? = null
    private var silence: Job? = null
    private var asking: Job? = null
    private var queueCheck: Job? = null
    private var opened = false
    private var ready = false

    /** The server has heard of this take. */
    private var started = resumed
    private var sent = 0L
    private val settled = mutableListOf<String>()
    private var partial = ""
    private var tidied: Tidied? = null
    private var hasResult = false
    private var finished = false
    private var finishSent = false
    private var cancelled = false
    private var over = false
    private var attempt = 0
    private var furthestReceived = 0L
    private var furthestSettled = 0
    private var own: OwnModels? = null

    /** Of [own]. */
    private var gateway: Server? = null

    /** Their own models didn't do it the last time, so this time it may be Sooth's. */
    private var ownFailed = false
    private var problem = Problem(UNREACHABLE)

    fun start() = act { connect() }

    fun audioAdded() = act { sendAudio() }

    /** The file has the whole take. */
    fun finish() = act {
        finished = true
        sendAudio()
    }

    /** Makes the server forget the take, reconnecting for it if needed. */
    fun cancel() = act {
        if (cancelled) return@act
        cancelled = true
        if (!started) end(null) else if (ready) send(ClientMessage.Cancel)
    }

    /** The network is back, so there is no reason to wait any longer. */
    fun retryNow() = act {
        val connecting = socket != null && !opened
        if (retry == null && !connecting) return@act
        retry?.cancel()
        retry = null
        next()
    }

    /** Stops without telling anyone. Another client can go on with the take. */
    fun close() = act { stop() }

    private fun act(block: suspend () -> Unit) {
        scope.launch { if (!over) block() }
    }

    private fun connect() {
        retry?.cancel()
        retry = null
        next = ::connect
        socket?.cancel()
        asking?.cancel()
        opened = false
        ready = false
        own = choose(ownModels())
        gateway = own?.gateway?.reach(server.http)
        problem = problem(UNREACHABLE)
        val to = gateway ?: server
        expectWord(if (own == null) silenceMs else minOf(GATEWAY_OPENS_WITHIN_MS, silenceMs))
        // While it connects, so that nobody waits for both.
        val certain = own == null
        val asked = scope.async {
            try {
                wishes(certain)
            } catch (error: IOException) {
                logFailure("Finding out who may hear a take", error)
                null
            }
        }
        asking = asked
        socket = to.http.newWebSocket(to.request("/api/take").build(), Listener(asked))
    }

    /** Anew for each attempt: whoever changes their settings doesn't have to say it all again. */
    private fun choose(models: OwnModels?): OwnModels? = when {
        hasResult && own == null -> null
        ownFailed && models?.gateway?.meanwhile == true && !hasResult -> null
        else -> models
    }

    private fun problem(code: String) = Problem(code, own?.gateway?.name)

    private inner class Listener(private val wishes: Deferred<Wishes?>) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) = on(webSocket) {
            opened = true
            expectWord()
            val wishes = wishes.await()
            // It may have ended while that was asked for.
            if (webSocket !== socket) return@on
            // Nothing of the take has gone anywhere yet.
            if (wishes == null) return@on interrupted()
            if (choose(wishes.own) != own) return@on connect()
            started = true
            val sealTo = own?.sealTo?.takeIf { save }
            send(ClientMessage.Start(file.id, context, wishes.settings, wishes.phrases, save, sealTo))
        }

        override fun onMessage(webSocket: WebSocket, text: String) = on(webSocket) {
            expectWord()
            receive(decode(text))
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = on(webSocket) {
            webSocket.close(1000, null)
            if (problem.code == UNREACHABLE) problem = problem(FAILED)
            disconnected(closedNormally = code == 1000 || code == 1005)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            val status = response?.code
            on(webSocket) {
                // Held until something changes. A gateway that doesn't know the link can be reached, so it isn't for Sooth.
                if (status == 401) return@on end(problem(if (own == null) UNAUTHORIZED else NOT_LINKED))
                if (status != null) problem = problem(FAILED)
                disconnected(closedNormally = false)
            }
        }

        private fun on(webSocket: WebSocket, block: suspend () -> Unit) = act {
            if (webSocket === socket) block()
        }
    }

    private fun expectWord(withinMs: Long = silenceMs) {
        silence?.cancel()
        silence = scope.launch {
            delay(withinMs)
            socket?.cancel()
            disconnected(closedNormally = false)
        }
    }

    private fun receive(message: ServerMessage) {
        when (message) {
            ServerMessage.Alive, ServerMessage.Unknown -> Unit
            is ServerMessage.Ready -> {
                ready = true
                if (cancelled) return send(ClientMessage.Cancel)
                settled.clear()
                if (message.settled.isNotEmpty()) settled += message.settled
                // The server has lost the take. Otherwise it sends the latest again.
                if (message.settled.isEmpty()) tidied = null
                sent = message.received
                finishSent = false
                noteProgress(message.received)
                emit(TakeEvent.Connected)
                showLive("")
                sendAudio()
            }
            is ServerMessage.Partial -> showLive(message.text)
            is ServerMessage.Final -> {
                settled += message.text
                noteProgress()
                showLive("")
            }
            is ServerMessage.Tidied -> {
                tidied = Tidied(message.text, message.covers)
                showLive(partial)
            }
            is ServerMessage.Changed -> {
                settled.clear()
                if (message.settled.isNotEmpty()) settled += message.settled
                tidied = null
                showLive("")
            }
            // The server finishes it by itself, and the recorder stops at the same length.
            ServerMessage.Limit -> finished = true
            is ServerMessage.Result -> {
                if (cancelled) return
                if (!hasResult) {
                    attempt = 0
                    hasResult = true
                    val (text, raw, cleanup, languages) = message
                    emit(TakeEvent.Result(text, raw, cleanup, own != null, languages))
                }
                if (message.raw.isEmpty() || !save) end(null)
            }
            // The server closes after this, and a cancelled take then deletes its recording.
            ServerMessage.Saved -> when {
                cancelled -> Unit
                own == null -> end(null)
                else -> {
                    hangUp()
                    bringHome()
                }
            }
            is ServerMessage.Error -> {
                problem = problem(message.code)
                // Refused before `ready`, it means the server has no key for the model rather than an outage.
                val noModel = message.code == "transcription_unavailable" && !ready
                if (message.code in FATAL || noModel) end(problem)
            }
        }
    }

    private suspend fun disconnected(closedNormally: Boolean) {
        val wasReady = ready
        val wasOpened = opened
        hangUp()
        // Nothing gets to the server from there without this phone.
        if (cancelled && own != null) return end(null)
        // The server closes normally once it has read the cancel, or when it had already saved the take.
        if (cancelled && wasReady && closedNormally) {
            val deleted = (!finished && !resumed) || deleteRecording()
            if (over) return
            if (deleted) return end(null)
        }
        if (own != null) {
            ownFailed = !wasOpened || problem.code == "transcription_unavailable"
            // Sooth's models hear all of it, from the start.
            if (choose(ownModels()) == null) return connect()
        } else if (!wasOpened) {
            ownFailed = false
        }
        tryAgain(problem, ::connect)
    }

    private fun interrupted() {
        hangUp()
        tryAgain(problem, ::connect)
    }

    private fun tryAgain(problem: Problem, again: () -> Unit) {
        next = again
        attempt++
        val delayMs = if (attempt > PATIENT_AFTER_ATTEMPTS) {
            PATIENT_DELAY_MS
        } else {
            RECONNECT_DELAYS_MS[minOf(attempt, RECONNECT_DELAYS_MS.size) - 1]
        }
        retry = scope.launch {
            delay(delayMs)
            retry = null
            again()
        }
        emit(TakeEvent.Interrupted(attempt, problem))
    }

    private fun bringHome() {
        val from = checkNotNull(gateway)
        val name = checkNotNull(own).gateway.name
        relay = scope.launch {
            try {
                bringHome(file.id, from, name, server)
                end(null)
            } catch (error: RefusedException) {
                when (error.problem.code) {
                    NOT_LINKED, UNAUTHORIZED, SAVE_FAILED -> end(error.problem)
                    // The audio is still here.
                    GONE -> tryAgain(Problem(FAILED, name), ::connect)
                    // Someone who doesn't use it any more doesn't get it from there either.
                    else -> tryAgain(error.problem) {
                        if (error.problem.gateway != null && ownModels() == null) connect() else bringHome()
                    }
                }
            }
        }
    }

    private suspend fun deleteRecording(): Boolean = withContext(Dispatchers.IO) {
        val request = server.request("/api/recordings/${file.id}").delete().build()
        try {
            server.http.newCall(request).execute().use { it.isSuccessful || it.code == 404 }
        } catch (_: IOException) {
            false
        }
    }

    private fun noteProgress(received: Long = 0) {
        val settledLength = settled.sumOf { it.length }
        if (received <= furthestReceived && settledLength <= furthestSettled) return
        attempt = 0
        furthestReceived = maxOf(furthestReceived, received)
        furthestSettled = maxOf(furthestSettled, settledLength)
    }

    private fun showLive(partial: String) {
        this.partial = partial
        if (!hasResult && !cancelled) emit(TakeEvent.Live(Words(joinPieces(settled), partial, tidied)))
    }

    private fun sendAudio() {
        val socket = socket
        if (socket == null || !ready || cancelled) return
        while (sent < file.length) {
            if (socket.queueSize() > MAX_QUEUED_BYTES) return sendAudioLater()
            val chunk = file.read(sent, MAX_FRAME_AUDIO_BYTES) ?: return
            socket.send(encodeFrame(sent, chunk))
            sent += chunk.size
        }
        if (finished && !finishSent) {
            finishSent = true
            send(ClientMessage.Finish(file.length))
        }
    }

    private fun sendAudioLater() {
        if (queueCheck != null) return
        queueCheck = scope.launch {
            delay(QUEUE_CHECK_MS)
            queueCheck = null
            sendAudio()
        }
    }

    private fun send(message: ClientMessage) {
        socket?.send(encode(message))
    }

    private fun hangUp() {
        silence?.cancel()
        asking?.cancel()
        queueCheck?.cancel()
        queueCheck = null
        // A close that nobody answers would keep the connection for another minute.
        if (opened) socket?.close(1000, null) else socket?.cancel()
        socket = null
        opened = false
        ready = false
    }

    private fun end(problem: Problem?) {
        stop()
        emit(TakeEvent.Ended(problem))
    }

    private fun stop() {
        over = true
        retry?.cancel()
        relay?.cancel()
        hangUp()
    }
}
