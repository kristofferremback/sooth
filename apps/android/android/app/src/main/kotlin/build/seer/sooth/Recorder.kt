package build.seer.sooth

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Process
import build.seer.sooth.take.FRAME_BYTES
import build.seer.sooth.take.MAX_TAKE_BYTES
import build.seer.sooth.take.SAMPLE_RATE
import build.seer.sooth.take.TakeFile
import build.seer.sooth.take.TakeStart
import java.io.Closeable
import java.io.IOException
import kotlin.concurrent.thread
import kotlin.math.log10
import kotlin.math.sqrt

/** The quietest and loudest speech that the bubble's mouth tells apart, in dB below full scale. */
private const val QUIET_DB = -52f
private const val LOUD_DB = -18f

/** 16 kHz mono s16le, recording from when it was made. */
interface AudioInput : Closeable {
    /** Fills the buffer, waiting for as long as that takes. */
    fun read(buffer: ByteArray)
}

/** Android may switch it off, or give it to another app. Then it gives silence, and [onSilenced] says so. */
@SuppressLint("MissingPermission")
class Microphone(onSilenced: (Boolean) -> Unit) : AudioInput {
    // Two seconds, so that a slow start of everything else loses nothing.
    private val record = AudioRecord(
        MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT, 20 * FRAME_BYTES,
    )
    private val silenced = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
            configs.find { it.clientAudioSessionId == record.audioSessionId }?.let { onSilenced(it.isClientSilenced) }
        }
    }

    init {
        if (record.state == AudioRecord.STATE_INITIALIZED) record.startRecording()
        if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            record.release()
            throw IOException("The microphone didn't start")
        }
        record.registerAudioRecordingCallback(Runnable::run, silenced)
        // The callback only hears of changes.
        if (record.activeRecordingConfiguration?.isClientSilenced == true) onSilenced(true)
    }

    override fun read(buffer: ByteArray) {
        var filled = 0
        while (filled < buffer.size) {
            val count = record.read(buffer, filled, buffer.size - filled)
            if (count <= 0) throw IOException("The microphone stopped with $count")
            filled += count
        }
    }

    override fun close() {
        record.unregisterAudioRecordingCallback(silenced)
        record.release()
    }
}

/** Records one take into its file, on a thread of its own. The callbacks are on that thread too. */
class Recorder(
    private val openInput: () -> AudioInput,
    private val file: TakeFile,
    private val start: TakeStart,
    private val onFrame: (level: Float) -> Unit,
    /** The file has all of it. With an error, all until then. */
    private val onEnd: (Exception?) -> Unit,
) {
    @Volatile
    private var stopping = false

    fun start() {
        thread(name = "recorder") {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            onEnd(record())
        }
    }

    /** Ends with the frame that is being recorded. */
    fun stop() {
        stopping = true
    }

    private fun record(): Exception? = try {
        openInput().use { input ->
            file.create(start)
            val frame = ByteArray(FRAME_BYTES)
            while (!stopping && file.length < MAX_TAKE_BYTES) {
                input.read(frame)
                file.append(frame, frame.size)
                onFrame(level(frame))
            }
        }
        null
    } catch (error: Exception) {
        error
    } finally {
        file.close()
    }
}

/** From 0 for silence to 1 for loud speech. */
private fun level(frame: ByteArray): Float {
    var sum = 0.0
    for (i in frame.indices step 2) {
        val sample = (frame[i].toInt() and 0xff) or (frame[i + 1].toInt() shl 8)
        sum += (sample * sample).toDouble()
    }
    val rms = sqrt(sum / (frame.size / 2)).toFloat()
    val db = 20 * log10(rms.coerceAtLeast(1f) / Short.MAX_VALUE)
    return ((db - QUIET_DB) / (LOUD_DB - QUIET_DB)).coerceIn(0f, 1f)
}
