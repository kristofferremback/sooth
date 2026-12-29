package build.seer.sooth

import android.media.MediaCodec
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import build.seer.sooth.take.Downsampler
import build.seer.sooth.take.SAMPLE_RATE
import java.io.IOException
import kotlinx.coroutines.CancellationException

private const val WAIT_US = 10_000L

/** So that what was opened never touches the disk. */
class Bytes(private val bytes: ByteArray) : MediaDataSource() {
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (position >= bytes.size) return -1
        val count = minOf(size, bytes.size - position.toInt())
        bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
        return count
    }

    override fun getSize() = bytes.size.toLong()

    override fun close() = Unit
}

/** Gives [take] an Ogg Opus file piece by piece, as the server wants to hear it: 16 kHz mono s16le. Blocks. */
fun decodeOpus(file: ByteArray, take: (ByteArray) -> Unit) {
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
        extractor.setDataSource(Bytes(file))
        val format = extractor.getTrackFormat(0)
        extractor.selectTrack(0)
        codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
        codec.configure(format, null, null, 0)
        codec.start()
        decode(extractor, codec, take)
    } catch (error: CancellationException) {
        // It is one of those too.
        throw error
    } catch (error: IllegalStateException) {
        // Also what a codec throws when it doesn't get on with the file.
        throw IOException("Decoding failed", error)
    } finally {
        codec?.release()
        extractor.release()
    }
}

private fun decode(extractor: MediaExtractor, codec: MediaCodec, take: (ByteArray) -> Unit) {
    val info = MediaCodec.BufferInfo()
    var downsampler: Downsampler? = null
    var allRead = false
    while (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM == 0) {
        val input = if (allRead) -1 else codec.dequeueInputBuffer(WAIT_US)
        if (input >= 0) {
            val size = extractor.readSampleData(codec.getInputBuffer(input)!!, 0)
            allRead = size < 0
            val flags = if (allRead) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0
            codec.queueInputBuffer(input, 0, maxOf(size, 0), maxOf(extractor.sampleTime, 0), flags)
            extractor.advance()
        }
        val output = codec.dequeueOutputBuffer(info, WAIT_US)
        if (output < 0) continue
        val to = downsampler ?: codec.getOutputFormat(output).let {
            Downsampler(
                it.getInteger(MediaFormat.KEY_SAMPLE_RATE) / SAMPLE_RATE,
                it.getInteger(MediaFormat.KEY_CHANNEL_COUNT),
            )
        }.also { downsampler = it }
        take(to.add(codec.getOutputBuffer(output)!!.asShortBuffer()))
        codec.releaseOutputBuffer(output, false)
    }
    downsampler?.let { take(it.end()) }
}
