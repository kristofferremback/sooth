package build.seer.sooth

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.util.Log
import build.seer.sooth.take.LOG_TAG
import build.seer.sooth.take.logFailure

/**
 * Keeps the microphone open while other apps are in front, and shows that it is. It doesn't record: that has begun by
 * the time this starts. Runs only while something is being recorded.
 */
class RecordingService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        running = this
        val finish = PendingIntent.getBroadcast(
            this, 0, Intent(this, FinishReceiver::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = Notification.Builder(this, RECORDING_CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.recording_notification))
            .setContentText(getString(R.string.recording_notification_text))
            .addAction(Notification.Action.Builder(null, getString(R.string.finish), finish).build())
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
        try {
            startForeground(RECORDING_NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
            Log.i(LOG_TAG, "Foreground service started")
        } catch (error: RuntimeException) {
            logFailure("The foreground service", error)
            onRefused?.invoke()
        }
        // Android demands startForeground even when the take was thrown away in the meantime.
        if (!wanted) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = null
    }

    /** All on the main thread. */
    companion object {
        private var wanted = false
        private var running: RecordingService? = null
        private var onRefused: (() -> Unit)? = null

        fun start(context: Context, onRefused: () -> Unit) {
            wanted = true
            this.onRefused = onRefused
            try {
                context.startForegroundService(Intent(context, RecordingService::class.java))
            } catch (error: IllegalStateException) {
                logFailure("The foreground service", error)
                onRefused()
            } catch (error: SecurityException) {
                logFailure("The foreground service", error)
                onRefused()
            }
        }

        fun stop() {
            wanted = false
            onRefused = null
            running?.stopSelf()
        }
    }
}
