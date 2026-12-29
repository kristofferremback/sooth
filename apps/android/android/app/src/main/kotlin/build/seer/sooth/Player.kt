package build.seer.sooth

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import build.seer.sooth.take.RefusedException
import build.seer.sooth.take.logFailure
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val TICK_MS = 200L

/** During a call, for example. */
private const val AUDIO_BUSY = "audio_busy"

/** Where a recording is. */
data class Playback(val id: String, val playing: Boolean, val positionMs: Int)

/** Plays one recording at a time, from memory. On the main thread. */
class Player(private val context: Context, private val scope: CoroutineScope) {
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val audio = context.getSystemService(AudioManager::class.java)

    // Whatever was playing goes on afterwards.
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes)
        .setWillPauseWhenDucked(true)
        .setOnAudioFocusChangeListener { if (it < 0) pause() }
        .build()

    /** The headphones went away, and nobody wants to hear it from the speaker instead. */
    private val unplugged = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = pause()
    }
    private var media: MediaPlayer? = null
    private var ticks: Job? = null

    /** The recording that is loaded. */
    var id: String? = null
        private set
    var onChange: (Playback) -> Unit = {}

    /** From the start. */
    fun load(id: String, opus: ByteArray) {
        unload()
        val media = MediaPlayer()
        try {
            media.setAudioAttributes(attributes)
            media.setDataSource(Bytes(opus))
            media.prepare()
        } catch (error: IOException) {
            media.release()
            throw error
        }
        media.setOnCompletionListener {
            stopTicking()
            it.seekTo(0)
            tell(playing = false, positionMs = 0)
        }
        media.setOnErrorListener { _, what, extra ->
            logFailure("Playing", IOException("MediaPlayer $what $extra"))
            unload()
            true
        }
        this.media = media
        this.id = id
    }

    fun play() {
        val media = media ?: return
        if (ticks != null) return
        if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) throw RefusedException(AUDIO_BUSY)
        context.registerReceiver(
            unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), Context.RECEIVER_NOT_EXPORTED,
        )
        media.start()
        ticks = scope.launch {
            while (true) {
                tell(playing = true)
                delay(TICK_MS)
            }
        }
    }

    fun pause() {
        if (ticks == null) return
        media?.pause()
        stopTicking()
        tell(playing = false)
    }

    fun seek(positionMs: Int) {
        val media = media ?: return
        media.seekTo(positionMs.toLong(), MediaPlayer.SEEK_CLOSEST)
        tell(playing = ticks != null, positionMs)
    }

    fun unload() {
        stopTicking()
        media?.release()
        media = null
        id?.let { onChange(Playback(it, playing = false, positionMs = 0)) }
        id = null
    }

    private fun stopTicking() {
        ticks?.cancel() ?: return
        ticks = null
        context.unregisterReceiver(unplugged)
        audio.abandonAudioFocusRequest(focus)
    }

    private fun tell(playing: Boolean, positionMs: Int = media?.currentPosition ?: 0) {
        id?.let { onChange(Playback(it, playing, positionMs)) }
    }
}
