package build.seer.sooth.take

import java.text.BreakIterator

// How languages put words next to each other. packages/protocol/src/writing.ts has the same.

/** Chinese, Japanese, Thai, Lao, Khmer and Burmese have no spaces between words. */
private const val UNSPACED =
    "\\p{script=Han}\\p{script=Hiragana}\\p{script=Katakana}\\p{script=Thai}\\p{script=Lao}\\p{script=Khmer}\\p{script=Myanmar}ー"

/** Their punctuation, which has its own space in it. */
private const val WIDE = "\u3001-\u3003\u3008-\u3011\u3014-\u301b・\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65"

private val HAS_UNSPACED = Regex("[$UNSPACED]")
private val ENDS_UNSPACED = Regex("[$UNSPACED$WIDE]\\p{M}*\\z")
private val STARTS_UNSPACED = Regex("^[$UNSPACED$WIDE]")
private val WORD = Regex("\\S+\\s*")
private val LETTER_OR_DIGIT = Regex("[\\p{L}\\p{N}]")
private val STARTS_WORD = Regex("[\\p{L}\\p{N}\\p{Ps}\\p{Pi}]")

/** Whether no space belongs between them, whatever else they are. */
fun areUnspaced(text: String, next: String) =
    ENDS_UNSPACED.containsMatchIn(text.takeLast(4)) || STARTS_UNSPACED.containsMatchIn(next)

/** Pieces of what someone said, as one text. */
fun joinPieces(texts: List<String>): String = buildString {
    for (next in texts) {
        if (isNotEmpty() && next.isNotEmpty() && !areUnspaced(takeLast(4).toString(), next)) append(' ')
        append(next)
    }
}

/** By its first letter, as browsers and phones do. */
fun isRightToLeft(text: String): Boolean {
    val letter = text.firstOrNull(Char::isLetter) ?: return false
    return letter.directionality in listOf(CharDirectionality.RIGHT_TO_LEFT, CharDirectionality.RIGHT_TO_LEFT_ARABIC)
}

/** Each with the punctuation and the space behind it, so that together they are the text, without space in front. */
fun splitWords(text: String): List<String> = WORD.findAll(text).map(MatchResult::value).flatMap { word ->
    if (!HAS_UNSPACED.containsMatchIn(word)) return@flatMap listOf(word)
    val words = mutableListOf<String>()
    for (segment in segments(word)) {
        val last = words.lastOrNull()
        // What opens goes with the word behind it, and the rest of the punctuation with the one before.
        if (last != null && (!STARTS_WORD.containsMatchIn(segment) || !LETTER_OR_DIGIT.containsMatchIn(last))) {
            words[words.size - 1] = last + segment
        } else {
            words += segment
        }
    }
    words
}.toList()

/** At every place where a word can begin or end. */
fun segments(text: String): List<String> {
    val breaks = BreakIterator.getWordInstance().apply { setText(text) }
    return generateSequence(breaks.first()) { breaks.next().takeIf { it != BreakIterator.DONE } }
        .zipWithNext(text::substring)
        .toList()
}
