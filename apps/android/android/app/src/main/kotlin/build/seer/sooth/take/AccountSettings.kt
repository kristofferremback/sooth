package build.seer.sooth.take

import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody

private const val WORDS_MAX = 100
private const val HEARD_AS_MAX = 3

/** Another device would have to change the same word again and again. */
private const val WRITE_ATTEMPTS = 3

/** Longer than this a take doesn't wait for what changed on other devices. Nothing said meanwhile is lost. */
private const val REFRESH_WITHIN_MS = 2_000L

/** For a try at what a take can't do without. */
private const val CERTAIN_WITHIN_MS = 3_000L
private val json = Json { ignoreUnknownKeys = true }
private val JSON_TYPE = "application/json".toMediaType()

/** The server gets the settings, and of the snippets only what someone says for them. */
class Known(
    val settings: TakeSettings = TakeSettings(),
    val snippets: List<Snippet> = emptyList(),
    /** Null when Sooth's models hear and tidy up. */
    val own: OwnModels? = null,
    val learnPrompt: String? = null,
)

/**
 * The account's words and settings for the bubble, which has no connection of its own between takes. They stay sealed in
 * a file, and only what changed since is asked for when a take starts. packages/client/src/live-settings.ts writes them.
 */
class AccountSettings(private val file: File, private val sealer: Sealer, private val vault: Vault) {
    @Serializable
    private data class Piece(val id: String, val version: Int, val content: String?)

    /** What the server answers. */
    @Serializable
    private class Changes(val number: Long, val pieces: List<Piece>)

    @Serializable
    private class Stored(val userId: String, val number: Long, val pieces: List<Piece>)

    /** Of all kinds of pieces in one. */
    @Serializable
    private class Content(
        val kind: String,
        val word: String = "",
        val heardAs: List<String> = emptyList(),
        val phrase: String = "",
        val addedAt: Double = 0.0,
        val text: String = "",
        val transcriptionModel: String? = null,
        val onlyMyVoice: Boolean? = null,
        val cleanupModel: String? = null,
        val cleanupLevel: String? = null,
        val setting: String = "",
        val name: String = "",
        val url: String = "",
        val secret: String = "",
        val certificate: String? = null,
        val on: Boolean = false,
        val meanwhile: Boolean = false,
    )

    @Serializable
    private class NewPiece(val version: Int, val content: String?)

    /** What `POST /api/learn` takes and answers. */
    @Serializable
    private class Correction(
        val heard: String,
        val written: String,
        val sentence: String,
        val cleanupModel: String? = null,
        val learnPrompt: String? = null,
    )

    @Serializable
    private class Lesson(val word: String?, val heard: String?)

    private val refreshing = Mutex()
    private var stored: Stored? = null
    private var isRead = false

    /**
     * The latest there are if [server] says so soon, or else those from before. None without the recovery key. Throws
     * instead of guessing when they have to be [certain], as they do before Sooth's models may hear anything.
     */
    suspend fun latest(server: Server, certain: Boolean = false): Known = withContext(Dispatchers.IO) {
        if (certain) {
            val userId = vault.userId ?: return@withContext Known()
            val quick = Server(quick(server.http), server.origin, server.token)
            try {
                refresh(quick, userId)
            } catch (error: RefusedException) {
                throw error
            } catch (error: IOException) {
                // As after the network has changed. The next one finds another connection.
                logFailure("Refreshing the settings", error)
                refresh(quick, userId)
            }
            if (vault.userId != userId) throw IOException("Someone else has signed in")
            return@withContext open()
        }
        try {
            vault.userId?.let { withTimeoutOrNull(REFRESH_WITHIN_MS) { refresh(server, it) } }
        } catch (error: IOException) {
            // Those from before still count.
            logFailure("Refreshing the settings", error)
        }
        known()
    }

    /** Those that are on the phone already. */
    fun known(): Known = try {
        open()
    } catch (error: IOException) {
        logFailure("Reading the settings", error)
        Known()
    }

    private fun quick(http: OkHttpClient) = http.newBuilder()
        .connectTimeout(CERTAIN_WITHIN_MS, TimeUnit.MILLISECONDS)
        .readTimeout(CERTAIN_WITHIN_MS, TimeUnit.MILLISECONDS)
        .build()

    private fun open(): Known = vault.userId?.let { open(read(it)) } ?: Known()

    /** Without the recovery key nobody can tell what they say. */
    val areOpen: Boolean
        get() = try {
            vault.isOpen
        } catch (error: IOException) {
            logFailure("Reading the recovery key", error)
            false
        }

    /** Not without the recovery key, nor for someone who doesn't want their text to go to a model. */
    val canLearn: Boolean
        get() = try {
            vault.isOpen && known().settings.cleanupLevel != "off"
        } catch (error: IOException) {
            logFailure("Reading the settings", error)
            false
        }

    /** The word that was learned from it, if there was one to learn, and what takes it back. */
    suspend fun learn(server: Server, change: Change): Pair<String, suspend (Server) -> Unit>? =
        withContext(Dispatchers.IO) {
            val known = latest(server, certain = true)
            val settings = known.settings
            val lesson = findLesson(
                server,
                known.own?.gateway,
                Correction(
                    change.heard, change.written, change.sentence, settings.cleanupModel, known.learnPrompt,
                ),
            )
            val word = lesson.word ?: return@withContext null
            val isNew = settings.words.orEmpty().none { it.equals(word, ignoreCase = true) }
            if (isNew && settings.words.orEmpty().size >= WORDS_MAX) return@withContext null
            val name = "word|${word.lowercase()}"
            var before: JsonObject? = null
            write(server, name) { known ->
                before = known
                val heardAs = known?.get("heardAs")?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
                buildJsonObject {
                    put("kind", "word")
                    put("addedAt", System.currentTimeMillis())
                    known?.forEach { (key, value) -> put(key, value) }
                    put("word", word)
                    putJsonArray("heardAs") {
                        for (heard in (listOfNotNull(lesson.heard) + heardAs).distinct().take(HEARD_AS_MAX)) add(heard)
                    }
                }
            }
            word to { later -> withContext(Dispatchers.IO) { write(later, name) { before } } }
        }

    /** By whatever may have heard the text. */
    private suspend fun findLesson(server: Server, gateway: Gateway?, correction: Correction): Lesson {
        if (gateway != null) {
            try {
                return gateway.reach(server.http).learn(correction, RefusedException(NOT_LINKED, gateway.name))
            } catch (error: IOException) {
                if (error is RefusedException || !gateway.meanwhile) throw error
            }
        }
        return server.learn(correction, RefusedException(UNAUTHORIZED))
    }

    private suspend fun Server.learn(correction: Correction, unknown: RefusedException): Lesson {
        val (code, body) = http.newCall(request("/api/learn").post(correction.toBody()).build()).answer()
        if (code == 401) throw unknown
        checkAnswer(code)
        return json.decodeFromString(body.decodeToString())
    }

    /** What this device gets to know of it is what it asks for when the next take starts. */
    private suspend fun write(server: Server, name: String, next: (JsonObject?) -> JsonObject?) {
        repeat(WRITE_ATTEMPTS) {
            val userId = vault.userId ?: return
            val box = vault.pieces ?: return
            refresh(server, userId)
            val id = box.idOf(name)
            val old = read(userId).pieces.find { it.id == id }
            val content = next(old?.content?.let { json.parseToJsonElement(box.open(id, old.version, it)).jsonObject })
            val version = (old?.version ?: 0) + 1
            val piece = NewPiece(version, content?.let { box.seal(id, version, it.toString()) })
            val (code) = server.http.newCall(server.request("/api/pieces/$id").put(piece.toBody()).build()).answer()
            // Another device was first.
            if (code != 409) return checkAnswer(code)
        }
        throw RefusedException(BROKEN)
    }

    private inline fun <reified Body> Body.toBody() = json.encodeToString(this).toRequestBody(JSON_TYPE)

    private fun checkAnswer(code: Int) {
        if (code == 401) throw RefusedException(UNAUTHORIZED)
        if (code !in 200..299) throw RefusedException(BROKEN)
    }

    @Synchronized
    fun clear() {
        stored = null
        isRead = true
        file.delete()
    }

    private suspend fun refresh(server: Server, userId: String) = refreshing.withLock {
        val known = read(userId)
        val request = server.request("/api/pieces?after=${known.number}").build()
        val (code, body) = server.http.newCall(request).answer()
        checkAnswer(code)
        val changes = json.decodeFromString<Changes>(body.decodeToString())
        if (changes.number == known.number) return@withLock
        val pieces = known.pieces.associateByTo(mutableMapOf()) { it.id }
        for (piece in changes.pieces) if (piece.version > (pieces[piece.id]?.version ?: 0)) pieces[piece.id] = piece
        write(Stored(userId, changes.number, pieces.values.toList()))
    }

    @Synchronized
    private fun read(userId: String): Stored {
        if (!isRead) stored = sealer.read(file)?.let { json.decodeFromString<Stored>(it.decodeToString()) }
        isRead = true
        return stored?.takeIf { it.userId == userId } ?: Stored(userId, 0, emptyList())
    }

    @Synchronized
    private fun write(next: Stored) {
        // Someone may have signed out meanwhile.
        if (vault.userId != next.userId) return
        sealer.write(file, json.encodeToString(next).encodeToByteArray())
        stored = next
        isRead = true
    }

    private fun open(stored: Stored): Known {
        val box = vault.pieces ?: return Known()
        val contents = stored.pieces.mapNotNull { (id, version, content) ->
            try {
                content?.let { json.decodeFromString<Content>(box.open(id, version, it)) }
            } catch (error: GeneralSecurityException) {
                logFailure("Opening a setting", error)
                null
            }
        }
        val choices = contents.find { it.kind == "choices" }
        val words = contents.filter { it.kind == "word" }.sortedBy { it.addedAt }.take(WORDS_MAX)
        val settings = TakeSettings(
            words = words.map { it.word },
            transcriptionModel = choices?.transcriptionModel,
            onlyMyVoice = choices?.onlyMyVoice,
            cleanupModel = choices?.cleanupModel,
            cleanupLevel = choices?.cleanupLevel,
            cleanupInstructions = contents.find { it.kind == "instructions" }?.text,
            tidyUpPrompt = contents.prompt("tidyUpPrompt"),
            changePrompt = contents.prompt("changePrompt"),
            mishearings = words.flatMap { known -> known.heardAs.map { Mishearing(known.word, it) } },
        )
        val snippets = contents.filter { it.kind == "snippet" }.take(SNIPPETS_MAX).map { Snippet(it.phrase, it.text) }
        val own = contents.find { it.kind == "gateway" && it.on }?.run {
            OwnModels(Gateway(name, url, secret, certificate, meanwhile), checkNotNull(vault.sealTo))
        }
        return Known(settings, snippets, own, contents.prompt("learnPrompt"))
    }

    private fun List<Content>.prompt(setting: String) = find { it.kind == "prompt" && it.setting == setting }?.text
}
