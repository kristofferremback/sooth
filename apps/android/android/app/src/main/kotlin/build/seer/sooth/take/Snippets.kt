package build.seer.sooth.take

// What packages/protocol/src/snippets.ts and packages/client/src/snippets.ts explain.

const val SNIPPETS_MAX = 100
private const val PASTE_HERE = "paste here"

/** Where whatever was copied goes. Only the app that is typed in gets to see that. */
const val PASTE_MARK = "⟦$PASTE_HERE⟧"
private const val PASTED = "[paste]"
private val MARK = Regex("⟦([^⟦⟧]*)⟧")

data class Snippet(val phrase: String, val text: String)

fun phrasesOf(snippets: List<Snippet>, mayPaste: Boolean): List<String> =
    snippets.map { it.phrase } + listOfNotNull(PASTE_HERE.takeIf { mayPaste })

/** Whether something takes the place of what was said. */
fun hasMarks(text: String): Boolean = MARK.containsMatchIn(text)

/** For typing: each [PASTE_MARK] is still there. */
fun fillIn(text: String, snippets: List<Snippet>): String = MARK.replace(text) { mark ->
    val phrase = mark.groupValues[1]
    if (mark.value == PASTE_MARK) {
        PASTE_MARK
    } else {
        snippets.find { it.phrase.equals(phrase, ignoreCase = true) }?.text ?: phrase
    }
}

fun fillInToRead(text: String, snippets: List<Snippet>): String = fillIn(text, snippets).replace(PASTE_MARK, PASTED)
