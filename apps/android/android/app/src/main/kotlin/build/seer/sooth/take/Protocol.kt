package build.seer.sooth.take

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.polymorphic
import okio.ByteString
import okio.ByteString.Companion.toByteString

// The same protocol as packages/protocol/src/take.ts, which explains it.

const val SAMPLE_RATE = 16_000
const val BYTES_PER_MS = SAMPLE_RATE * 2 / 1000
const val FRAME_BYTES = 100 * BYTES_PER_MS
const val MAX_TAKE_BYTES = 60L * 60 * 1000 * BYTES_PER_MS
const val MAX_FRAME_AUDIO_BYTES = 256 * 1024
private const val FRAME_HEADER_BYTES = 4

const val CONTEXT_TERMS_MAX = 200
const val CONTEXT_TERM_LENGTH_MAX = 80
const val CONTEXT_TEXT_MAX = 2_000
const val CONTEXT_SELECTED_MAX = 4_000
const val CONTEXT_APP_MAX = 200

@Serializable
data class TakeContext(
    val terms: List<String> = emptyList(),
    val before: String = "",
    val after: String = "",
    val app: String = "",
    val selected: String = "",
)

/** What someone corrected before: [heard] was [word]. */
@Serializable
data class Mishearing(val word: String, val heard: String)

/** The server uses its own defaults for what is null. */
@Serializable
data class TakeSettings(
    val words: List<String>? = null,
    val transcriptionModel: String? = null,
    val onlyMyVoice: Boolean? = null,
    val languages: List<String>? = null,
    val onlyLanguages: Boolean? = null,
    val cleanupModel: String? = null,
    val cleanupLevel: String? = null,
    val cleanupInstructions: String? = null,
    val tidyUpPrompt: String? = null,
    val changePrompt: String? = null,
    val mishearings: List<Mishearing>? = null,
)

/**
 * What someone has set up for every take: also what they may say for a text that the server doesn't get to see. Without
 * [own], Sooth's models hear it.
 */
class Wishes(val settings: TakeSettings, val phrases: List<String>, val own: OwnModels? = null)

@Serializable
sealed interface ClientMessage {
    @Serializable
    @SerialName("start")
    data class Start(
        val takeId: String,
        val context: TakeContext,
        val settings: TakeSettings,
        val phrases: List<String> = emptyList(),
        val save: Boolean = true,
        /** Only for a gateway, which doesn't know whose phone this is. */
        val sealTo: SealTo? = null,
    ) : ClientMessage

    @Serializable
    @SerialName("finish")
    data class Finish(val bytes: Long) : ClientMessage

    @Serializable
    @SerialName("cancel")
    data object Cancel : ClientMessage
}

@Serializable
sealed interface ServerMessage {
    @Serializable
    @SerialName("alive")
    data object Alive : ServerMessage

    @Serializable
    @SerialName("ready")
    data class Ready(val received: Long, val settled: String) : ServerMessage

    @Serializable
    @SerialName("partial")
    data class Partial(val text: String) : ServerMessage

    @Serializable
    @SerialName("final")
    data class Final(val text: String) : ServerMessage

    @Serializable
    @SerialName("tidied")
    data class Tidied(val text: String, val covers: Int) : ServerMessage

    @Serializable
    @SerialName("changed")
    data class Changed(val settled: String) : ServerMessage

    @Serializable
    @SerialName("limit")
    data object Limit : ServerMessage

    @Serializable
    @SerialName("result")
    data class Result(
        val text: String,
        val raw: String,
        val cleanup: String,
        /** The codes of those that it was surely said in. A gateway may be too old to tell. */
        val languages: List<String> = emptyList(),
    ) : ServerMessage

    @Serializable
    @SerialName("saved")
    data object Saved : ServerMessage

    @Serializable
    @SerialName("error")
    data class Error(val code: String) : ServerMessage

    /** From a newer server. */
    @Serializable
    data object Unknown : ServerMessage
}

@OptIn(ExperimentalSerializationApi::class)
private val json = Json {
    ignoreUnknownKeys = true
    serializersModule = SerializersModule {
        polymorphic(ServerMessage::class) { defaultDeserializer { ServerMessage.Unknown.serializer() } }
    }
}

fun encode(message: ClientMessage): String = json.encodeToString(ClientMessage.serializer(), message)

fun decode(message: String): ServerMessage = json.decodeFromString(ServerMessage.serializer(), message)

fun encodeFrame(offset: Long, audio: ByteArray): ByteString {
    val frame = ByteBuffer.allocate(FRAME_HEADER_BYTES + audio.size).order(ByteOrder.LITTLE_ENDIAN)
    frame.putInt(offset.toInt()).put(audio).flip()
    return frame.toByteString()
}
