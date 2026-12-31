package build.seer.sooth.take

import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.security.SecureRandom
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class TakeStart(
    /** The email address it was recorded for. It is never sent with another account. */
    val account: String,
    val createdAt: Long,
    val context: TakeContext = TakeContext(),
    /** Someone's own models were to hear it, which stays so while nobody can read the settings. */
    val own: Boolean = false,
)

/**
 * One take on disk, so that nothing is lost when the process dies. Its directory has the sealed [TakeStart], the audio
 * so far, and an empty file `delivered` or `cancelled` once that has happened. It goes when the server has saved or
 * forgotten the take.
 */
class TakeFile(private val dir: File, private val sealer: Sealer) {
    val id: String = dir.name
    private val startFile = File(dir, "start")
    private val audioFile = File(dir, "audio")
    private val deliveredFile = File(dir, "delivered")
    private val cancelledFile = File(dir, "cancelled")
    private var output: FileOutputStream? = null
    private var deleted = false

    /** Whole samples: a dying process may have left half of one. */
    @Volatile
    var length = audioFile.length() and 1L.inv()
        private set

    @Volatile
    var delivered = deliveredFile.exists()
        private set

    @Volatile
    var cancelled = cancelledFile.exists()
        private set

    fun exists(): Boolean = dir.exists()

    fun readStart(): TakeStart? = sealer.read(startFile)?.let { Json.decodeFromString(it.decodeToString()) }

    /** Must come before any audio, or a take would be left behind that belongs to nobody. */
    @Synchronized
    fun create(start: TakeStart) {
        if (deleted || cancelled || startFile.exists()) return
        writeStart(start)
    }

    @Synchronized
    fun update(start: TakeStart) {
        if (!deleted && !cancelled) writeStart(start)
    }

    private fun writeStart(start: TakeStart) {
        dir.mkdirs()
        sealer.write(startFile, Json.encodeToString(start).encodeToByteArray())
    }

    @Synchronized
    fun append(pcm: ByteArray, count: Int) {
        if (deleted || cancelled) return
        val output = output ?: FileOutputStream(audioFile, true).also { output = it }
        output.write(pcm, 0, count)
        length += count
    }

    /** Null once the take was thrown away, which can happen while it is being sent. */
    @Synchronized
    fun read(offset: Long, max: Int): ByteArray? {
        if (deleted || cancelled) return null
        return RandomAccessFile(audioFile, "r").use { file ->
            val chunk = ByteArray(minOf(max.toLong(), length - offset).toInt())
            file.seek(offset)
            file.readFully(chunk)
            chunk
        }
    }

    /** From here on the text is on the phone, and only saving is left. */
    @Synchronized
    fun markDelivered() {
        delivered = true
        if (!deleted) deliveredFile.createNewFile()
    }

    @Synchronized
    fun markCancelled() {
        cancelled = true
        if (deleted || !dir.exists()) return
        cancelledFile.createNewFile()
        closeOutput()
        audioFile.delete()
    }

    @Synchronized
    fun close() = closeOutput()

    @Synchronized
    fun delete() {
        deleted = true
        closeOutput()
        dir.deleteRecursively()
    }

    private fun closeOutput() {
        output?.close()
        output = null
    }

    companion object {
        fun create(parent: File, sealer: Sealer): TakeFile {
            val bytes = ByteArray(16).also(SecureRandom()::nextBytes)
            return TakeFile(File(parent, "take_" + bytes.joinToString("") { "%02x".format(it) }), sealer)
        }
    }
}
