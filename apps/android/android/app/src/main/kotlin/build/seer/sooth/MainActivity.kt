package build.seer.sooth

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.common.assets.ReactFontManager
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {
    override fun getMainComponentName(): String = "Sooth"

    override fun createReactActivityDelegate(): ReactActivityDelegate =
        DefaultReactActivityDelegate(this, mainComponentName)

    override fun onCreate(savedInstanceState: Bundle?) {
        val fonts = ReactFontManager.getInstance()
        fonts.addCustomFont(this, "Commissioner", R.font.commissioner_plain)
        fonts.addCustomFont(this, "Commissioner Written", R.font.commissioner_written)
        intent = addressed(intent)
        super.onCreate(savedInstanceState)
    }

    override fun onNewIntent(intent: Intent) {
        // React Native reads it from here when it is still starting.
        this.intent = addressed(intent)
        super.onNewIntent(this.intent)
    }

    /** React Native only tells the screens about an address. */
    private fun addressed(intent: Intent): Intent {
        if (intent.component?.shortClassName != ".SettingsActivity") return intent
        return settings(this)
    }

    override fun onResume() {
        super.onResume()
        // The person may have solved what kept a take from being sent.
        sooth.takes.retryHeld()
        sooth.updates.look()
    }

    companion object {
        /** Opens the app at its settings. */
        fun settings(context: Context) =
            Intent(Intent.ACTION_VIEW, Uri.parse("sooth:settings"), context, MainActivity::class.java)
    }
}
