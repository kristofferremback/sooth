package build.seer.sooth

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
        super.onCreate(savedInstanceState)
    }

    override fun onResume() {
        super.onResume()
        // The person may have solved what kept a take from being sent.
        sooth.takes.retryHeld()
    }

    override fun onStop() {
        super.onStop()
        // Android cuts off what plays without a service of its own.
        sooth.stopPlaying()
    }
}
