package build.seer.sooth.screen

import build.seer.sooth.take.CONTEXT_TERMS_MAX
import build.seer.sooth.take.CONTEXT_TERM_LENGTH_MAX

// What counts as a term is shown by packages/protocol/test/screen-terms.json, which every app's tests read.

private val TOKEN = Regex("""[\p{L}\p{N}_@.\-]+(\(\))?""")
private val URL_OR_EMAIL = Regex("""\b\w+://\S+|[\w.+-]+@[\w-]+(\.[\w-]+)+""")
private val HANDLE = Regex("""@\w[\w.\-]+""")
private val CAMEL_OR_PASCAL = Regex("""[\p{L}\p{N}]*\p{Ll}\p{Lu}[\p{L}\p{N}]*""")
private val SNAKE = Regex("""_*[\p{L}\p{N}]+(_+[\p{L}\p{N}]+)+_*""")
private val KEBAB = Regex("""[\p{L}\p{N}]+([.\-]+[\p{L}\p{N}]+)*-[\p{L}\p{N}]+([.\-]+[\p{L}\p{N}]+)*""")
private val DOTTED = Regex("""\.?[\p{L}_][\p{L}\p{N}_\-]+(\.[\p{L}_][\p{L}\p{N}_\-]+)+""")
private val DOTFILE = Regex("""\.\p{Ll}[\p{L}\p{N}_\-]+""")
private val FILE = Regex("""[\p{L}\p{N}_\-]{2,}(\.[\p{L}\p{N}_\-]+)*\.\p{L}[\p{L}\p{N}]{0,4}""")
private val CALL = Regex("""[\p{L}_][\p{L}\p{N}_.]*\(\)""")

/** One to three capitalised words after a word or a comma: `ask Anna Karlsson`. */
private val NAME = Regex(
    """(?<=[\p{Ll}\p{N}],?\x20)\p{Lu}[\p{L}\p{N}'’\-]+(\x20\p{Lu}[\p{L}\p{N}'’\-]+){0,2}(?![\p{L}\p{N}_@(]|\.\p{L})""",
)
private val STARTS_LOW = Regex("""[\p{Ll}\p{N}]""")

/** Names and identifiers in what is on the screen, in the order they come. Everything else stays behind. */
fun findTerms(texts: Sequence<String>): List<String> =
    texts.flatMap(::termsIn).distinct().take(CONTEXT_TERMS_MAX).toList()

private fun termsIn(text: String): Sequence<String> {
    val clean = URL_OR_EMAIL.replace(text, " ")
    val identifiers = TOKEN.findAll(clean)
        .mapNotNull { match -> identifier(match.value)?.let { match.range.first to it } }
    val names = NAME.findAll(clean)
        .filter { isMidSentence(clean, it.range.first) }
        .map { it.range.first to it.value.trimEnd('\'', '’', '-') }
    return (identifiers + names).sortedBy { it.first }.map { it.second }.filter { it.length <= CONTEXT_TERM_LENGTH_MAX }
}

private fun identifier(token: String): String? {
    val word = token.trimEnd('.', '-').trimStart('-')
    if (CALL.matches(word)) return word.removeSuffix("()")
    val isIdentifier = HANDLE.matches(word) || CAMEL_OR_PASCAL.matches(word) || SNAKE.matches(word) ||
        (KEBAB.matches(word) && word.any(Char::isDigit) && word.any(Char::isLetter)) ||
        DOTTED.matches(word) || DOTFILE.matches(word) || (FILE.matches(word) && word.any(Char::isLetter))
    return word.takeIf { isIdentifier }
}

/** `New Message Settings` is a heading, where capitals say nothing. */
private fun isMidSentence(text: String, at: Int): Boolean {
    val before = text.substring(0, at - 1)
    return before.endsWith(',') || STARTS_LOW.matchesAt(before, before.lastIndexOf(' ') + 1)
}
