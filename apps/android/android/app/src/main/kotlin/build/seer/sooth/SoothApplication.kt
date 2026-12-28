package build.seer.sooth

import android.app.Application
import androidx.appcompat.app.AppCompatDelegate
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost

class SoothApplication : Application(), ReactApplication {
    lateinit var sooth: Sooth
        private set

    override val reactHost: ReactHost by lazy {
        getDefaultReactHost(applicationContext, PackageList(this).packages + SoothPackage())
    }

    override fun onCreate() {
        super.onCreate()
        // The app has one palette, which is dark. Android and React Native choose the colour of the bars' icons by this.
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_YES)
        sooth = Sooth(this)
        sooth.start()
        loadReactNative(this)
    }
}
