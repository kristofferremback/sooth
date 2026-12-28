package build.seer.sooth.bubble

import build.seer.sooth.take.Words

/** More than fit on any line. */
private const val MOST = 60

/** A word on the line. [index] counts from the start of the take, so that a corrected guess keeps its place. */
data class LineWord(val index: Int, val text: String, val settled: Boolean, val tidied: Boolean)

/** The last words heard, one by one. Those that the tidied text already stands for are marked. */
fun lineWords(words: Words): List<LineWord> {
    val covers = words.tidied?.covers ?: words.settled.length
    val all = "${words.settled} ${words.partial}"
    var skip = -MOST
    eachWord(all) { _, _ -> skip++ }
    val line = mutableListOf<LineWord>()
    var index = 0
    eachWord(all) { from, to ->
        if (index >= skip) line += LineWord(index, all.substring(from, to), to <= words.settled.length, to <= covers)
        index++
    }
    return line
}

private inline fun eachWord(text: String, found: (from: Int, to: Int) -> Unit) {
    var from = 0
    while (from < text.length) {
        if (text[from].isWhitespace()) {
            from++
            continue
        }
        var to = from
        while (to < text.length && !text[to].isWhitespace()) to++
        found(from, to)
        from = to
    }
}
