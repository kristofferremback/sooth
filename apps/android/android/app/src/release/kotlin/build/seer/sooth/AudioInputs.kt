package build.seer.sooth

import android.content.Context

@Suppress("UNUSED_PARAMETER")
fun openAudioInput(context: Context, onSilenced: (Boolean) -> Unit): AudioInput = Microphone(onSilenced)
