package build.seer.sooth.take

import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient

/** How long the bubble waits for a spoken take that gets no further. */
const val GIVE_UP_MS = 10_000L

/** After this many tries a take that the server has trouble with lets the next one go first. */
private const val ATTEMPTS_BEFORE_NEXT = 3

/** The problem of a take whose own code failed. */
const val BROKEN = "broken"

/** Where takes are shown while someone waits for them: the bubble. */
interface TakeFront {
    fun live(id: String, words: Words)

    /** What keeps the take from getting further, [UNREACHABLE] or something at the server. Null when nothing does. */
    fun trouble(id: String, problem: Problem?)

    /**
     * Puts the text where the person is typing, and what they copied at each [PASTE_MARK] in it, or says where it went
     * instead. Null [replaces] any selected text, and otherwise it is the only one that may be replaced. What was put in
     * for a phrase, as [filledIn] says, isn't for the server.
     */
    suspend fun deliver(text: RecentText, replaces: String?, filledIn: Boolean)

    /** There were no words in it. */
    fun empty()

    /** It takes too long, because of this if anything. The take goes on by itself, and its text will be in Recent. */
    fun late(problem: Problem?)

    /** The server won't take it as things are. It stays on the phone. */
    fun refused(id: String, problem: Problem)

    /** What [TakeList.waiting] says may have changed. */
    fun changed()
}

/**
 * Every take that isn't saved yet, and the only owner of what happens to one after it was recorded.
 *
 * A take starts at the front, where the bubble shows it. There the texts are delivered in the order they were spoken.
 * It moves to the back when it gets no further for a while, when it was refused, or when the bubble goes away. At the
 * back takes are sent one at a time, because the server runs three at once and the one being spoken goes first.
 * Their texts are never typed anywhere, as the person has moved on: they go to Recent and [notifyReady].
 *
 * Belongs to the process, as a take outlives the service that recorded it. Everything but file work is on [scope],
 * which must be the main thread.
 */
class TakeList(
    private val dir: File,
    private val sealer: Sealer,
    private val http: OkHttpClient,
    private val origin: String,
    private val credentials: Credentials,
    private val recent: RecentTexts,
    private val settings: AccountSettings,
    private val scope: CoroutineScope,
    private val mayPaste: () -> Boolean = { false },
    private val giveUpMs: Long = GIVE_UP_MS,
    private val silenceMs: Long = SILENCE_MS,
    private val onChange: () -> Unit = {},
    private val notifyReady: (RecentText) -> Unit,
) {
    private class Take(val file: TakeFile, var start: TakeStart, val resumed: Boolean) {
        var context = start.context
        var client: TakeClient? = null
        var clientScope: CoroutineScope? = null
        var events: Channel<TakeEvent>? = null
        var recorded = resumed
        var text: RecentText? = null
        var filledIn = false

        /** See [TakeFront.deliver]. */
        var replaces: String? = null
        var giveUp: Job? = null

        /** The most that was heard of it, also by a server that has lost it since. */
        var heard = 0

        /** Connecting again solves only [UNREACHABLE]. Anything else is over when more is heard than before. */
        var trouble: Problem? = Problem(UNREACHABLE)

        /** Those that the server listened for. */
        @Volatile
        var snippets = emptyList<Snippet>()

        /** Refused, so it waits for something to change. */
        var held = false

        /** Why it was refused, until the server takes it. */
        var refusal: Problem? = null
    }

    /** Oldest first, except that one the server has trouble with goes last. */
    private val takes = LinkedHashMap<String, Take>()
    private val front = ArrayDeque<Take>()
    private var delivering = false
    private var shownOn: TakeFront? = null

    /** Takes from an earlier process that can't be read right now. */
    private var unread = 0

    /** Something that has been spoken isn't where it belongs yet. */
    val waiting: Boolean
        get() = delivering || front.any { it.recorded }

    /** What signing out would lose. */
    val unsent: Int
        get() = takes.values.count { !it.file.cancelled } + unread

    /** Those of them that nothing shows, as the bubble has moved on. */
    val late: Int
        get() = takes.values.count { !it.file.cancelled && it !in front && it.text == null && it.refusal == null }

    /** Why the server doesn't take one of them, for as long as that is so. Being signed out isn't about the take. */
    val refusal: Problem?
        get() = takes.values.firstNotNullOfOrNull { it.refusal }

    /** Picks up what an earlier process left behind. */
    fun load() = scope.launch {
        val found = withContext(Dispatchers.IO) {
            dir.listFiles().orEmpty().map { TakeFile(it, sealer) }.map { it to runCatching(it::readStart) }
        }
        unread = 0
        for ((file, reading) in found.sortedBy { (_, reading) -> reading.getOrNull()?.createdAt }) {
            // One that was begun meanwhile, or is gone.
            if (file.id in takes || !file.exists()) continue
            val start = reading.getOrNull()
            when {
                start != null && (file.length > 0 || file.cancelled) ->
                    takes[file.id] = Take(file, start, resumed = true)
                reading.isFailure -> unread++
                // Nothing was recorded yet.
                file.length == 0L -> file.delete()
            }
        }
        sendNext()
        changed()
    }

    fun showOn(next: TakeFront) {
        shownOn = next
    }

    /** The bubble is gone, for example because the service was switched off. */
    fun hide() {
        shownOn = null
        for (take in front.toList()) toBack(take)
    }

    /**
     * The caller records into the file, creating it with this start first, and calls [connect] when it has a context.
     */
    fun begin(account: Account): Pair<TakeFile, TakeStart> {
        // The person is here, so whatever stopped older takes may have been solved.
        retryHeld()
        val start = TakeStart(account.email, System.currentTimeMillis())
        val take = Take(TakeFile.create(dir, sealer), start, resumed = false)
        takes[take.file.id] = take
        front += take
        changed()
        return take.file to start
    }

    suspend fun connect(id: String, context: TakeContext) {
        val take = takes[id] ?: return
        take.context = context
        withContext(Dispatchers.IO) { keep(take, take.start.copy(context = context, own = settings.known().own != null)) }
        if (take in front && take.client == null) open(take)
    }

    private fun keep(take: Take, start: TakeStart) {
        take.start = start
        try {
            take.file.update(start)
        } catch (error: IOException) {
            logFailure("Keeping how a take starts", error)
        }
    }

    fun audioAdded(id: String) {
        takes[id]?.client?.audioAdded()
    }

    /** The file has the whole take. */
    fun finish(id: String) {
        val take = takes[id] ?: return
        if (take.file.cancelled) return
        take.recorded = true
        take.client?.finish()
        watch(take)
        // It may have moved to the back while it was being recorded.
        sendNext()
        changed()
    }

    /** Leaves nothing, here or on the server. Only possible while it is being recorded. */
    fun cancel(id: String) {
        val take = takes[id] ?: return
        if (take.recorded || take.text != null) return
        take.file.markCancelled()
        take.recorded = true
        leaveFront(take)
        val client = take.client
        if (client != null) client.cancel() else remove(take)
        deliver()
        changed()
    }

    fun networkIsBack() {
        for (take in takes.values) take.client?.retryNow()
    }

    fun retryHeld() {
        for (take in takes.values) take.held = false
        if (unread > 0) load()
        sendNext()
    }

    /** What was recorded for someone else waits for them. */
    fun signedIn() {
        for (take in takes.values.toList()) {
            if (take.start.account == credentials.signedIn?.email) continue
            close(take)
            leaveFront(take)
        }
        retryHeld()
    }

    /** Signing out: nothing may be left for the next account to find. */
    fun clear() {
        for (take in takes.values.toList()) {
            close(take)
            leaveFront(take)
            remove(take)
        }
        // Also what couldn't be read.
        dir.deleteRecursively()
        unread = 0
        changed()
    }

    private fun open(take: Take) {
        val account = credentials.signedIn
        val token = account?.token
        if (token == null || account.email != take.start.account) return ended(take, Problem(UNAUTHORIZED))
        val events = Channel<TakeEvent>(Channel.UNLIMITED)
        val clientScope = CoroutineScope(
            Dispatchers.Default.limitedParallelism(1) + Job(scope.coroutineContext.job) +
                CoroutineExceptionHandler { _, error ->
                    logFailure("A take", error)
                    events.trySend(TakeEvent.Ended(Problem(BROKEN)))
                },
        )
        val server = Server(http, origin, token)
        val client = TakeClient(
            server, take.file, take.context, clientScope, { settings.known().own },
            { certain -> wishesFor(take, server, certain) }, take.resumed, silenceMs,
        ) { events.trySend(it) }
        take.client = client
        take.clientScope = clientScope
        take.events = events
        // One at a time, so that a text is on the phone before the take it came from is forgotten.
        scope.launch {
            for (event in events) {
                if (take.client !== client) continue
                try {
                    receive(take, event, token)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    logFailure("Showing a take", error)
                }
            }
        }
        if (take.file.cancelled) client.cancel() else if (take.recorded) client.finish()
        client.start()
    }

    private suspend fun wishesFor(take: Take, server: Server, certain: Boolean): Wishes {
        val known = settings.latest(server, certain)
        if (isLocked(take)) throw IOException("The recovery key is missing")
        if (known.own != null && !take.start.own) {
            withContext(Dispatchers.IO) { keep(take, take.start.copy(own = true)) }
        }
        take.snippets = known.snippets
        return Wishes(known.settings, phrasesOf(known.snippets, mayPaste()), known.own)
    }

    private suspend fun receive(take: Take, event: TakeEvent, token: String) {
        val shown = shownOn.takeIf { take in front }
        when (event) {
            TakeEvent.Connected -> {
                if (take.trouble?.code == UNREACHABLE) take.trouble = null
                take.refusal = null
                shown?.trouble(take.file.id, take.trouble)
                changed()
            }
            is TakeEvent.Live -> {
                val heard = event.words.settled.length + event.words.partial.length
                if (heard > take.heard) {
                    take.heard = heard
                    take.trouble = null
                    shown?.trouble(take.file.id, null)
                    watch(take)
                }
                val tidied = event.words.tidied?.let { it.copy(text = fillInToRead(it.text, take.snippets)) }
                shown?.live(take.file.id, event.words.copy(tidied = tidied))
            }
            is TakeEvent.Interrupted -> {
                take.trouble = event.problem
                shown?.trouble(take.file.id, event.problem)
                // Without a reason from the server another take would fare no better.
                val isAboutTake = event.problem.code != UNREACHABLE && event.problem.code != FAILED
                if (isAboutTake && event.attempt >= ATTEMPTS_BEFORE_NEXT) letNextGoFirst(take)
            }
            is TakeEvent.Result -> receiveText(take, event, token)
            is TakeEvent.Ended -> {
                if (event.problem?.code == UNAUTHORIZED) credentials.reject(token)
                ended(take, event.problem)
            }
        }
    }

    private suspend fun receiveText(take: Take, result: TakeEvent.Result, token: String) {
        val words = result.text
        // Delivered by an earlier process, or cancelled at the same moment.
        if (take.file.delivered || take.file.cancelled) return
        val durationMs = take.file.length / BYTES_PER_MS
        val text =
            RecentText(take.file.id, words, take.start.createdAt, durationMs, result.raw, result.cleanup)
        take.giveUp?.cancel()
        learnLanguages(result.languages, token)
        if (words.isNotEmpty()) {
            try {
                // In this order: a process that dies in between shows the text twice in one place, not never.
                withContext(Dispatchers.IO) {
                    recent.add(text)
                    take.file.markDelivered()
                }
            } catch (error: IOException) {
                logFailure("Keeping a text", error)
            }
        }
        // Only a model that saw the selected text can have told an order about it from a text that replaces it.
        take.replaces = when (result.cleanup) {
            "off" -> null
            "cleaned" -> take.context.selected
            else -> ""
        }
        take.filledIn = hasMarks(words)
        take.text = text.copy(text = fillIn(words, take.snippets))
        if (take in front) deliver() else if (words.isNotEmpty()) notifyReady(text)
        sendNext()
    }

    /** The text doesn't wait for that. */
    private fun learnLanguages(codes: List<String>, token: String) = scope.launch {
        try {
            settings.hearLanguages(Server(http, origin, token), codes)
        } catch (error: IOException) {
            logFailure("Learning a language", error)
        }
    }

    private fun deliver() {
        if (delivering) return
        delivering = true
        scope.launch {
            try {
                while (true) {
                    val take = front.firstOrNull() ?: break
                    val text = take.text ?: break
                    front.removeFirst()
                    val shown = shownOn
                    try {
                        when {
                            text.text.isEmpty() -> shown?.empty()
                            shown == null -> notifyReady(text)
                            else -> shown.deliver(text, take.replaces, take.filledIn)
                        }
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        // It is in Recent, and the next one has to come all the same.
                        logFailure("Delivering a text", error)
                    }
                }
            } finally {
                delivering = false
                changed()
            }
        }
    }

    private fun ended(take: Take, problem: Problem?) {
        close(take)
        if (problem == null) {
            // One that has a text may still wait for an earlier one.
            if (take.text == null) leaveFront(take)
            remove(take)
            deliver()
        } else {
            take.held = true
            take.refusal = problem.takeIf { it.code != UNAUTHORIZED }
            if (take in front) {
                val shown = shownOn
                toBack(take)
                shown?.refused(take.file.id, problem)
            }
        }
        sendNext()
        changed()
    }

    /** Starts the clock for a spoken take, anew whenever it gets further. Being connected alone gets it nowhere. */
    private fun watch(take: Take) {
        if (take !in front || !take.recorded || take.text != null) return
        take.giveUp?.cancel()
        take.giveUp = scope.launch {
            delay(giveUpMs)
            take.giveUp = null
            toBack(take)
            shownOn?.late(take.trouble)
        }
    }

    private fun toBack(take: Take) {
        leaveFront(take)
        val text = take.text
        if (text != null && text.text.isNotEmpty()) notifyReady(text)
        if (isBusyBesides(take)) close(take)
        sendNext()
        deliver()
        changed()
    }

    private fun leaveFront(take: Take) {
        take.giveUp?.cancel()
        take.giveUp = null
        front -= take
    }

    private fun isBusyBesides(take: Take?) =
        takes.values.any { it !== take && it !in front && it.client != null && it.text == null }

    /** Someone's own models were to hear it, and which those are can't be read. Sooth's mustn't. */
    private fun isLocked(take: Take) = take.start.own && !settings.areOpen

    private fun canSend(take: Take) = take !in front && take.recorded && take.client == null && !take.held &&
        take.start.account == credentials.signedIn?.email && !isLocked(take)

    private fun sendNext() {
        if (isBusyBesides(null)) return
        takes.values.firstOrNull(::canSend)?.let(::open)
    }

    private fun letNextGoFirst(take: Take) {
        if (take in front || take.text != null || takes.values.none(::canSend)) return
        close(take)
        takes.remove(take.file.id)
        takes[take.file.id] = take
        sendNext()
    }

    private fun close(take: Take) {
        val clientScope = take.clientScope
        take.client?.close()
        take.client = null
        take.clientScope = null
        take.events?.close()
        take.events = null
        // After the close, which is the last thing that runs there.
        clientScope?.launch { clientScope.cancel() }
    }

    private fun remove(take: Take) {
        takes -= take.file.id
        take.file.delete()
    }

    private fun changed() {
        shownOn?.changed()
        onChange()
    }
}
