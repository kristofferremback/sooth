package build.seer.sooth.bubble

import build.seer.sooth.take.Words

/** More than fit on any line. */
private const val MOST = 60

/** [above] is when it is in the text above the line. */
data class LineWord(val text: String, val settled: Boolean, val above: Boolean)

/** The last words of the take: as they would be typed, and after those the ones that nobody tidied up yet. */
fun lineWords(words: Words): List<LineWord> {
    val (settled, partial, tidied) = words
    val line = ArrayDeque<LineWord>()
    line.addWordsBefore(partial, settled = false, above = false)
    if (tidied != null) line.addWordsBefore(settled.drop(tidied.covers), settled = true, above = false)
    line.addWordsBefore(tidied?.text ?: settled, settled = true, above = true)
    return line
}

/** From the end, as a take can be an hour long. */
private fun ArrayDeque<LineWord>.addWordsBefore(text: String, settled: Boolean, above: Boolean) {
    var to = text.length
    while (size < MOST) {
        while (to > 0 && text[to - 1].isWhitespace()) to--
        if (to == 0) return
        var from = to
        while (from > 0 && !text[from - 1].isWhitespace()) from--
        addFirst(LineWord(text.substring(from, to), settled, above))
        to = from
    }
}

/**
 * For each of the [next] words the index of the one in [shown] whose place it takes, or null for a new one. The others
 * leave. A word that was heard or written in another way takes the place of the one before it.
 */
fun takePlaces(shown: List<String>, next: List<String>): List<Int?> {
    val places = MutableList<Int?>(next.size) { null }
    val matches = matchWords(shown.map(::bare), next.map(::bare))
    var from = 0
    var to = 0
    for ((i, j) in matches + (shown.size to next.size)) {
        // What is before the first match has glided out at the start, so there the last ones belong together.
        val late = if (to == 0 && matches.isNotEmpty()) i - from - (j - to) else 0
        for (at in to until j) places[at] = (from + at - to + late).takeIf { it in from until i }
        if (j < next.size) places[j] = i
        from = i + 1
        to = j + 1
    }
    return places
}

/** The longest common subsequence, as pairs of indexes into [a] and [b]. */
private fun matchWords(a: List<String>, b: List<String>): List<Pair<Int, Int>> {
    // common[i][j] is how many words a[i..] and b[j..] share.
    val common = Array(a.size + 1) { IntArray(b.size + 1) }
    for (i in a.indices.reversed()) {
        for (j in b.indices.reversed()) {
            common[i][j] = if (a[i] == b[j]) common[i + 1][j + 1] + 1 else maxOf(common[i + 1][j], common[i][j + 1])
        }
    }
    val pairs = mutableListOf<Pair<Int, Int>>()
    var i = 0
    var j = 0
    while (i < a.size && j < b.size) {
        when {
            a[i] == b[j] -> pairs += i++ to j++
            common[i + 1][j] >= common[i][j + 1] -> i++
            else -> j++
        }
    }
    return pairs
}

/** Without what tidying up changes in a word that stays. */
private fun bare(word: String) = word.lowercase().replace(NO_LETTER, "").ifEmpty { word }

private val NO_LETTER = Regex("""[^\p{L}\p{M}\p{N}]""")
