package build.seer.sooth.take

import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.Request

private const val WORDS_MAX = 100

/** Longer than this a take doesn't wait for what changed on other devices. Nothing said meanwhile is lost. */
private const val REFRESH_WITHIN_MS = 2_000L
private val json = Json { ignoreUnknownKeys = true }

/** The server gets the settings, and of the snippets only what someone says for them. */
class Known(val settings: TakeSettings = TakeSettings(), val snippets: List<Snippet> = emptyList())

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
        val phrase: String = "",
        val addedAt: Double = 0.0,
        val text: String = "",
        val transcriptionModel: String? = null,
        val cleanupModel: String? = null,
        val cleanupLevel: String? = null,
    )

    private val refreshing = Mutex()
    private var stored: Stored? = null
    private var isRead = false

    /** The latest there are if [server] says so soon, or else those from before. None without the recovery key. */
    suspend fun latest(server: Server): Known = withContext(Dispatchers.IO) {
        read { userId ->
            withTimeoutOrNull(REFRESH_WITHIN_MS) { refresh(server, userId) }
            open(read(userId))
        }
    }

    /** Those that are on the phone already. */
    fun known(): Known = read { open(read(it)) }

    private inline fun read(known: (userId: String) -> Known): Known = try {
        vault.userId?.let(known) ?: Known()
    } catch (error: IOException) {
        // The Keystore, as a server that can't be reached is no reason to go without.
        logFailure("Reading the settings", error)
        Known()
    }

    @Synchronized
    fun clear() {
        stored = null
        isRead = true
        file.delete()
    }

    private suspend fun refresh(server: Server, userId: String) = refreshing.withLock {
        val known = read(userId)
        val request = Request.Builder()
            .url("${server.origin}/api/pieces?after=${known.number}")
            .header("authorization", "Bearer ${server.token}")
            .build()
        val (code, body) = try {
            server.http.newCall(request).answer()
        } catch (_: IOException) {
            return@withLock
        }
        if (code != 200) return@withLock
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
        val settings = TakeSettings(
            words = contents.filter { it.kind == "word" }.sortedBy { it.addedAt }.take(WORDS_MAX).map { it.word },
            transcriptionModel = choices?.transcriptionModel,
            cleanupModel = choices?.cleanupModel,
            cleanupLevel = choices?.cleanupLevel,
            cleanupInstructions = contents.find { it.kind == "instructions" }?.text,
        )
        val snippets = contents.filter { it.kind == "snippet" }.take(SNIPPETS_MAX).map { Snippet(it.phrase, it.text) }
        return Known(settings, snippets)
    }
}
