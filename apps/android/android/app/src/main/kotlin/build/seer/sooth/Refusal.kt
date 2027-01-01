package build.seer.sooth

import android.content.Context
import build.seer.sooth.take.NOT_LINKED
import build.seer.sooth.take.Problem

/** Why nothing takes a recording, and the page where that can be solved. For the bubble and for the app. */
class Refusal(private val text: Int, val action: Action? = null, private val gateway: String? = null) {
    /** The app has `SETTINGS` itself. The others are on the web. */
    class Action(val label: Int, val path: String)

    fun text(context: Context): String = context.getString(text, gateway)

    companion object {
        const val SETTINGS = "/app/settings"

        fun of(problem: Problem) = when (problem.code) {
            "no_public_key" -> Refusal(R.string.refused_no_key, Action(R.string.finish_set_up, "/app"))
            "transcription_unavailable" ->
                Refusal(R.string.refused_no_model, Action(R.string.open_settings, SETTINGS))
            "free_hour_used" -> Refusal(R.string.refused_free_hour)
            "free_budget_used" -> Refusal(R.string.refused_free_budget)
            NOT_LINKED -> Refusal(R.string.refused_not_linked, gateway = problem.gateway)
            else -> Refusal(R.string.refused_broken)
        }
    }
}
