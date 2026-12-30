package build.seer.sooth

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import build.seer.sooth.take.PASTE_MARK
import build.seer.sooth.take.RecentText

const val RECORDING_CHANNEL = "recording-now"
const val RECORDING_NOTIFICATION_ID = 1
private const val READY_CHANNEL = "ready"
private const val READY_NOTIFICATION_ID = 2

fun createNotificationChannels(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java)
    fun channel(id: String, name: Int) =
        NotificationChannel(id, context.getString(name), NotificationManager.IMPORTANCE_DEFAULT)
    // Any less important, and Android may leave it off the lock screen, where its button is needed most.
    val recording = channel(RECORDING_CHANNEL, R.string.recording_channel).apply { setSound(null, null) }
    manager.createNotificationChannels(listOf(recording, channel(READY_CHANNEL, R.string.ready_channel)))
}

fun canNotifyReady(context: Context): Boolean {
    val manager = context.getSystemService(NotificationManager::class.java)
    val isOn = manager.getNotificationChannel(READY_CHANNEL).importance != NotificationManager.IMPORTANCE_NONE
    return isOn && manager.areNotificationsEnabled()
}

/** For a text that came when nobody was waiting for it any more. Without its words, as the phone may be locked. */
fun notifyReady(context: Context, text: RecentText) {
    // A copy would take the place of what belongs in it.
    val hasPaste = PASTE_MARK in text.text
    val action = if (hasPaste) {
        PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
    } else {
        val copy = Intent(context, CopyReceiver::class.java).setData(Uri.fromParts("take", text.id, null))
        PendingIntent.getBroadcast(context, 0, copy, PendingIntent.FLAG_IMMUTABLE)
    }
    val notification = Notification.Builder(context, READY_CHANNEL)
        .setSmallIcon(R.drawable.ic_notification)
        .setContentTitle(context.getString(if (hasPaste) R.string.ready_in_app else R.string.ready_notification))
        .setContentIntent(action)
        .setAutoCancel(true)
        .build()
    context.getSystemService(NotificationManager::class.java).notify(text.id, READY_NOTIFICATION_ID, notification)
}

fun cancelNotifications(context: Context) = context.getSystemService(NotificationManager::class.java).cancelAll()

fun copyText(context: Context, text: String) {
    val clip = ClipData.newPlainText(context.getString(R.string.app_name), text)
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
}

/** A tap on the notification. Android itself shows what was copied. */
class CopyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.data?.schemeSpecificPart ?: return
        val sooth = context.sooth
        sooth.recentToRead().find { it.id == id }?.let { copyText(context, it.text) }
    }
}

/** The button on the notification of a recording, which also works while the phone is locked. */
class FinishReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        context.sooth.bubble?.dictation?.finish()
    }
}
