package build.seer.sooth.take

import kotlinx.serialization.Serializable

/** Someone who changes more than this at once says something else. */
private const val CHANGED_WORDS_MAX = 3

/** A change that stays like it is for this long is done. */
private const val DONE_AFTER_MS = 1_500L

/** On each side of a change. */
private const val SENTENCE_WORDS_MAX = 25
private const val SENTENCE_LENGTH_MAX = 500
private const val WORD_LENGTH_MAX = 50

private val SPACE = Regex("\\s+")
private const val PUNCTUATION = "\\s.,:;!?…\"'“”„‘’«»()\\[\\]*_\u3001-\u3003\u3008-\u3011・\uff01-\uff0f\uff1a-\uff20،؛؟।"
private val AROUND = Regex("^[$PUNCTUATION]+|[$PUNCTUATION]+$")
private val ENDS_IN_WORD = Regex("[^$PUNCTUATION]\\z")
private val ENDS_SENTENCE = Regex("[.!?…。！？؟।][\"'”’)」』]*\\s*$")

private val LETTER = Regex("\\p{L}")

/** Devices read only so much of a long field, which may start and end in the middle of a word. */
private fun Field.whole() = Field(
    if (before.length < CONTEXT_TEXT_MAX || before.first().isWhitespace()) before
    else before.drop(splitWords(before).first().length),
    if (after.length < CONTEXT_TEXT_MAX || after.last().isWhitespace()) after
    else after.dropLast(splitWords(after).last().length),
)

private fun joined(words: List<String>) = words.joinToString("").trim().replace(SPACE, " ")

private fun bare(text: String) = AROUND.replace(text, "")

/** The text of a field, on both sides of the cursor. */
data class Field(val before: String, val after: String)

/** A few words that Sooth wrote, what someone put in their place, and the sentence with those in it. */
@Serializable
data class Change(val heard: String, val written: String, val sentence: String)

/**
 * A text that Sooth typed, for as long as someone can still correct it. Finds the few words they put in the place of
 * others. packages/client/src/typed-text.ts does the same for the desktop app.
 */
class TypedText private constructor(
    /** What the field had when the text was new. */
    private val words: List<String>,
    /** Where the text is in it. */
    private val from: Int,
    private val to: Int,
) {
    private class Seen(val change: Change, val since: Long, val again: Boolean)

    /** Each change that is in the text now. */
    private var seen = mapOf<Pair<String, String>, Seen>()
    private val told = mutableSetOf<Pair<String, String>>()

    /** What was changed and is done, once each. Null when the text is gone: then [left] has the rest. */
    fun look(read: Field, now: Long): List<Change>? {
        val field = read.whole()
        val next = splitWords(field.before + field.after)
        val pairs = match(words, next)
        val kept = pairs.filter { (i) -> i in from until to }
        if (kept.isEmpty() || kept.size * 2 < to - from) return null
        val text = kept.first().second..kept.last().second
        // Behind a full stop, the word before it is done.
        val cursor = if (ENDS_IN_WORD.containsMatchIn(field.before)) splitWords(field.before).size else -1

        val seen = mutableMapOf<Pair<String, String>, Seen>()
        val done = mutableListOf<Change>()
        var i = 0
        var j = 0
        for ((nextI, nextJ) in pairs + (words.size to next.size)) {
            val (start, end) = within(i, nextI, next, j, nextJ)
            val change = if (i >= from && nextI <= to) changeOf(words.subList(i, nextI), next, start, end, text) else null
            if (change != null) {
                val key = change.heard to change.written
                val before = this.seen[key]
                val since = before?.since ?: now
                seen[key] = Seen(change, since, before != null)
                // They may still be writing the word that the cursor is behind.
                if (end != cursor && now - since >= DONE_AFTER_MS && told.add(key)) done += change
            }
            i = nextI + 1
            j = nextJ + 1
        }
        this.seen = seen
        return done
    }

    /** What was changed before the text was sent, or before it was time to stop looking. */
    fun left(): List<Change> =
        // What was only there once may be half a word.
        seen.filter { (key, value) -> value.again && told.add(key) }.values.map { it.change }

    /** Without what someone wrote in front of the text or behind it, which is right next to its first and last words. */
    private fun within(i: Int, endI: Int, next: List<String>, j: Int, endJ: Int): Pair<Int, Int> {
        var start = j
        var end = endJ
        if (endI == to && endI > i) {
            val sentence = next.subList(j, endJ).indexOfFirst { it.endsSentence() }
            end = minOf(endJ, j + endI - i, if (sentence < 0) endJ else j + sentence + 1)
        }
        if (i == from && endI > i) {
            val before = next.take(maxOf(j, end - 1)).indexOfLast { it.endsSentence() }
            start = maxOf(j, end - (endI - i), before + 1)
        }
        return start to end
    }

    private fun changeOf(old: List<String>, next: List<String>, j: Int, endJ: Int, text: IntRange): Change? {
        if (old.size > CHANGED_WORDS_MAX || endJ - j > CHANGED_WORDS_MAX) return null
        val heard = bare(joined(old))
        val written = bare(joined(next.subList(j, endJ)))
        if (heard.isEmpty() || written.isEmpty()) return null
        if (maxOf(heard.length, written.length) > WORD_LENGTH_MAX) return null
        // Nothing that was in the field already.
        var start = j
        while (start > maxOf(text.first, j - SENTENCE_WORDS_MAX) && !next[start - 1].endsSentence()) start--
        var end = endJ
        while (end < minOf(text.last + 1, endJ + SENTENCE_WORDS_MAX) && !next[end - 1].endsSentence()) end++
        return Change(heard, written, joined(next.subList(start, end)).take(SENTENCE_LENGTH_MAX))
    }

    companion object {
        /** Right after typing, with the cursor behind the text. Null when it isn't there. */
        fun find(text: String, read: Field): TypedText? {
            val field = read.whole()
            val typed = splitWords(text)
            val words = splitWords(field.before)
            // Backwards, or what was there already could pass for the beginning of it.
            val spoken = typed.filter(LETTER::containsMatchIn)
            val there = match(spoken.reversed(), words.takeLast(typed.size).reversed())
            // Some apps make something else of a list or a link.
            if (there.isEmpty() || there.size * 2 < minOf(spoken.size, words.size)) return null
            return TypedText(words + splitWords(field.after), words.size - 1 - there.last().second, words.size)
        }
    }
}

private fun String.endsSentence() = ENDS_SENTENCE.containsMatchIn(this)

/** The longest common subsequence, as pairs of indexes. Punctuation can change without making another word of it. */
private fun match(before: List<String>, after: List<String>): List<Pair<Int, Int>> {
    val a = before.map(::bare)
    val b = after.map(::bare)
    // How many words a[i..] and b[j..] share.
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
