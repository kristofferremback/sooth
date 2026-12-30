package build.seer.sooth

import build.seer.sooth.bubble.Expression
import build.seer.sooth.bubble.Look
import build.seer.sooth.bubble.Stone
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.viewmanagers.SoothStoneManagerDelegate
import com.facebook.react.viewmanagers.SoothStoneManagerInterface

/** The bubble's stone for the app's screens. The TypeScript side is src/StoneNativeComponent.ts. */
class StoneManager : SimpleViewManager<Stone>(), SoothStoneManagerInterface<Stone> {
    private val delegate = SoothStoneManagerDelegate(this)

    override fun getName() = "SoothStone"

    override fun getDelegate() = delegate

    override fun createViewInstance(context: ThemedReactContext) = Stone(context, Look(context))

    override fun setExpression(view: Stone, expression: String?) {
        view.expression = when (expression) {
            "chewing" -> Expression.CHEWING
            "written" -> Expression.WRITTEN
            else -> Expression.REST
        }
    }

    override fun setMouthOnly(view: Stone, mouthOnly: Boolean) {
        view.mouthOnly = mouthOnly
    }
}
