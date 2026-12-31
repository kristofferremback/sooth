package build.seer.sooth.take

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Someone is looking at it, so after some eight seconds without getting any further it's better to say so. */
private const val ATTEMPTS = 6

/**
 * Has the server, or someone's own models, write a recording out once more, without saving anything there. [decode]
 * puts the audio into [file], calling what it is given for each piece, and the file is gone afterwards.
 */
@OptIn(ExperimentalCoroutinesApi::class)
suspend fun runAgain(
    server: Server,
    file: TakeFile,
    context: TakeContext,
    wishes: Wishes,
    decode: (added: () -> Unit) -> Unit,
): TakeEvent.Result {
    val result = CompletableDeferred<TakeEvent.Result>()
    val clientScope = CoroutineScope(
        // On its own, because it has to say goodbye to the server also when the caller is cancelled.
        Dispatchers.Default.limitedParallelism(1) + Job() +
            CoroutineExceptionHandler { _, error -> result.completeExceptionally(error) },
    )
    val client = TakeClient(server, file, context, clientScope, { wishes.own }, { _ -> wishes }, save = false) { event ->
        when (event) {
            is TakeEvent.Result -> result.complete(event)
            is TakeEvent.Interrupted ->
                if (event.attempt >= ATTEMPTS) result.completeExceptionally(RefusedException(event.problem))
            is TakeEvent.Ended -> result.completeExceptionally(RefusedException(event.problem ?: Problem(BROKEN)))
            TakeEvent.Connected, is TakeEvent.Live -> Unit
        }
    }
    return try {
        client.start()
        withContext(Dispatchers.IO) {
            decode {
                ensureActive()
                // The server may refuse at once, long before all of it is decoded.
                if (result.isCompleted) result.getCompletionExceptionOrNull()?.let { throw it }
                client.audioAdded()
            }
        }
        client.finish()
        result.await()
    } finally {
        client.cancel()
        client.close()
        // After the close, which is the last thing that runs there.
        clientScope.launch { clientScope.cancel() }
        file.delete()
    }
}
