package build.seer.sooth

import build.seer.sooth.bubble.Expression
import build.seer.sooth.bubble.Look
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewGroupManager
import com.facebook.react.viewmanagers.SoothCellManagerDelegate
import com.facebook.react.viewmanagers.SoothCellManagerInterface
import com.facebook.react.viewmanagers.SoothStageManagerDelegate
import com.facebook.react.viewmanagers.SoothStageManagerInterface

/** The TypeScript side is src/StageNativeComponent.ts. */
class StageManager : ViewGroupManager<Stage>(), SoothStageManagerInterface<Stage> {
    private val delegate = SoothStageManagerDelegate(this)

    override fun getName() = "SoothStage"

    override fun getDelegate() = delegate

    override fun createViewInstance(context: ThemedReactContext) = Stage(context, Look(context))

    override fun setFlight(view: Stage, flight: ReadableMap?) {
        if (flight != null) view.play(Flight(flight, view.resources.displayMetrics.density))
    }

    override fun setExpression(view: Stage, expression: String?) {
        view.setExpression(if (expression == "chewing") Expression.CHEWING else Expression.REST)
    }
}

/** The TypeScript side is src/CellNativeComponent.ts. */
class CellManager : ViewGroupManager<Cell>(), SoothCellManagerInterface<Cell> {
    private val delegate = SoothCellManagerDelegate(this)

    override fun getName() = "SoothCell"

    override fun getDelegate() = delegate

    override fun createViewInstance(context: ThemedReactContext) = Cell(context)

    override fun setName(view: Cell, name: String?) {
        view.name = name.orEmpty()
    }

    override fun setDock(view: Cell, dock: Boolean) {
        view.dock = dock
    }

    override fun setOrder(view: Cell, order: Int) {
        view.order = order
    }

    override fun setCovered(view: Cell, covered: Boolean) {
        view.covered = covered
    }
}
