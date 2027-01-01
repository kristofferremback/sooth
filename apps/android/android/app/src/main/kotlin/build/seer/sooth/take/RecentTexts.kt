package build.seer.sooth.take

import java.io.File
import java.io.IOException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

const val RECENT_MAX = 20

@Serializable
data class RecentText(
    val id: String,
    val text: String,
    val createdAt: Long,
    /** The rest is missing where an older version, or the app, has put the text here. */
    val durationMs: Long? = null,
    /** How it was said. */
    val raw: String? = null,
    val cleanup: String? = null,
)

/** The last texts made on this phone, so that one that wasn't inserted can be found. */
class RecentTexts(private val file: File, private val sealer: Sealer, private val onChange: () -> Unit = {}) {
    /** What the file has. Null until it could be read. */
    private var stored: List<RecentText>? = null

    /** Those that couldn't be written yet. */
    private var unwritten = emptyList<RecentText>()

    /** Newest first. */
    @Synchronized
    fun list(): List<RecentText> = try {
        merge(read())
    } catch (error: IOException) {
        logFailure("Reading the texts", error)
        merge(emptyList())
    }

    /** When it throws, the text is in the list all the same, and is written with the next one. */
    fun add(text: RecentText) {
        try {
            synchronized(this) {
                unwritten += text
                val all = merge(read())
                sealer.write(file, Json.encodeToString(all).encodeToByteArray())
                stored = all
                unwritten = emptyList()
            }
        } finally {
            onChange()
        }
    }

    /** It was deleted or run again elsewhere in the app. */
    fun change(id: String, text: String?) {
        synchronized(this) {
            val old = list().find { it.id == id } ?: return
            unwritten = unwritten.filterNot { it.id == id }
            val all = merge(read()).mapNotNull { if (it.id != id) it else text?.let { next -> RecentText(id, next, old.createdAt, old.durationMs) } }
            sealer.write(file, Json.encodeToString(all).encodeToByteArray())
            stored = all
            unwritten = emptyList()
        }
        onChange()
    }

    fun clear() {
        synchronized(this) {
            stored = emptyList()
            unwritten = emptyList()
            file.delete()
        }
        onChange()
    }

    private fun read(): List<RecentText> = stored
        ?: sealer.read(file)?.let { Json.decodeFromString<List<RecentText>>(it.decodeToString()) }.orEmpty()
            .also { stored = it }

    /** A take that is sent again after its text was lost with a process has one entry, with its latest text. */
    private fun merge(written: List<RecentText>) =
        (written + unwritten).associateBy { it.id }.values.sortedByDescending { it.createdAt }.take(RECENT_MAX)
}
