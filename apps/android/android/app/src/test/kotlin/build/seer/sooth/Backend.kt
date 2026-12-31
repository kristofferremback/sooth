package build.seer.sooth

import build.seer.sooth.take.Mishearing
import java.io.Closeable
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Request

/** The real server, from apps/android/test/serve.ts, in a process of its own. */
class Backend : Closeable {
    @Serializable
    private data class Where(
        val origin: String,
        val control: String,
        val email: String,
        val token: String,
        val userId: String,
        val publicKey: String,
        val recoveryKey: String,
    )

    /** As the server has it. */
    @Serializable
    data class Sealed(val id: String, val payload: String)

    @Serializable
    data class Context(val terms: List<String>, val before: String, val after: String, val app: String, val selected: String = "")

    @Serializable
    data class Recording(val id: String, val raw: String, val text: String, val context: Context)

    @Serializable
    data class Status(val sessions: Int, val texts: Int)

    @Serializable
    data class Diagnostic(val app: String, val phone: String, val kind: String, val detail: String)

    @Serializable
    private data class Paired(val token: String)

    private val json = Json { ignoreUnknownKeys = true }
    private val http = OkHttpClient()
    private val process = ProcessBuilder("bun", "apps/android/test/serve.ts")
        .directory(File(checkNotNull(System.getProperty("sooth.repository"))))
        .redirectError(ProcessBuilder.Redirect.INHERIT)
        .start()
    private val where = json.decodeFromString<Where>(process.inputStream.bufferedReader().readLine())
    val origin = where.origin
    val email = where.email
    val token = where.token
    val userId = where.userId
    val publicKey: ByteArray = Base64.getDecoder().decode(where.publicKey)
    val recoveryKey = where.recoveryKey

    fun tell(action: String): String {
        val request = Request.Builder().url("${where.control}/$action").build()
        return http.newCall(request).execute().use { it.body?.string().orEmpty() }
    }

    /** Of [said] 1 and 2. */
    fun record(): Sealed = json.decodeFromString(tell("record"))

    fun recordings(): List<Recording> = json.decodeFromString(tell("recordings"))

    fun mishearings(): List<Mishearing> = json.decodeFromString(tell("mishearings"))

    fun diagnostics(): List<Diagnostic> = json.decodeFromString(tell("diagnostics"))

    fun status(): Status = json.decodeFromString(tell("status"))

    fun pair(): String = json.decodeFromString<Paired>(tell("pair")).token

    override fun close() {
        process.outputStream.close()
        process.waitFor()
    }
}

/** What the server's fake provider hears as `zebra1 zebra2`: 100 ms for each word, whose samples are its number. */
fun speak(vararg words: Int): ByteArray {
    val audio = ByteBuffer.allocate(words.size * 3_200).order(ByteOrder.LITTLE_ENDIAN)
    for (word in words) repeat(1_600) { audio.putShort(word.toShort()) }
    return audio.array()
}

/** Long enough for the end of a sentence. */
val PAUSE = speak(0, 0, 0, 0, 0, 0, 0)

fun said(vararg words: Int) = words.joinToString(" ") { "zebra$it" }

/** The cleanup's answer to it. */
fun written(vararg words: Int) = said(*words).uppercase()
