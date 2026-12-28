package build.seer.sooth

import android.content.Context
import android.os.SystemClock
import build.seer.sooth.take.BYTES_PER_MS
import java.io.File
import java.io.InputStream

/** The microphone, unless a test put a file in its place. */
fun openAudioInput(context: Context, onSilenced: (Boolean) -> Unit): AudioInput {
    val file = File(context.filesDir, "microphone.pcm")
    val hurry = if (File(context.filesDir, "hurry").exists()) 500 else 1
    return if (file.exists()) PlayedFile(file, hurry) else Microphone(onSilenced)
}

/** As fast as it was spoken, or [hurry] times that, and silence after that. */
private class PlayedFile(file: File, private val hurry: Int) : AudioInput {
    private val audio: InputStream = file.inputStream()
    private val start = SystemClock.uptimeMillis()
    private var playedMs = 0L

    override fun read(buffer: ByteArray) {
        playedMs += buffer.size / BYTES_PER_MS
        SystemClock.sleep(maxOf(0, start + playedMs / hurry - SystemClock.uptimeMillis()))
        val count = audio.readNBytes(buffer, 0, buffer.size)
        buffer.fill(0, count)
    }

    override fun close() = audio.close()
}
