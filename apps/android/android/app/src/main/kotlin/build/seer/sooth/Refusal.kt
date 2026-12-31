package build.seer.sooth

/** Why the server doesn't take a recording, and the page where that can be solved. For the bubble and for the app. */
class Refusal(val text: Int, val action: Action? = null) {
    /** The app has `SETTINGS` itself. The others are on the web. */
    class Action(val label: Int, val path: String)

    companion object {
        const val SETTINGS = "/settings"

        fun of(problem: String) = when (problem) {
            "no_public_key" -> Refusal(R.string.refused_no_key, Action(R.string.finish_set_up, "/"))
            "transcription_unavailable" ->
                Refusal(R.string.refused_no_model, Action(R.string.open_settings, SETTINGS))
            "free_hour_used" -> Refusal(R.string.refused_free_hour)
            "free_budget_used" -> Refusal(R.string.refused_free_budget)
            else -> Refusal(R.string.refused_broken)
        }
    }
}
