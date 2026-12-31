package build.seer.sooth

import android.app.Activity
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability

/** New versions from Google Play, without going there. A Sooth that came from elsewhere never hears of any. */
class Updates(manager: AppUpdateManager, private val changed: () -> Unit) {
    enum class Step { NONE, AVAILABLE, COMING, READY }

    var step = Step.NONE
        private set(value) {
            if (field == value) return
            field = value
            changed()
        }

    /** Play takes each of these only once. */
    private var latest: AppUpdateInfo? = null
    private val listener = InstallStateUpdatedListener { look() }

    var manager = manager.also { it.registerListener(listener) }
        set(value) {
            field = value.also { it.registerListener(listener) }
        }

    fun look() {
        // It fails for someone who doesn't have Sooth from Play, and they have nothing to do about that here.
        manager.appUpdateInfo.addOnSuccessListener { info ->
            latest = info
            step = when (info.installStatus()) {
                InstallStatus.DOWNLOADED -> Step.READY
                InstallStatus.PENDING, InstallStatus.DOWNLOADING, InstallStatus.INSTALLING -> Step.COMING
                else -> if (isAvailable(info)) Step.AVAILABLE else Step.NONE
            }
        }
    }

    private fun isAvailable(info: AppUpdateInfo) =
        info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE &&
            info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)

    /** Play asks first, and gets it while Sooth goes on. */
    fun start(activity: Activity) {
        val info = latest ?: return
        latest = null
        manager.startUpdateFlow(info, activity, AppUpdateOptions.defaultOptions(AppUpdateType.FLEXIBLE))
            .addOnCompleteListener { look() }
    }

    /** Closes Sooth and opens the new one. */
    fun finish() {
        manager.completeUpdate()
    }
}
