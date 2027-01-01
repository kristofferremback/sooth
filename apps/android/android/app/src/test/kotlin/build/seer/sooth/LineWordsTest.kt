package build.seer.sooth

import build.seer.sooth.bubble.LineWord
import build.seer.sooth.bubble.lineWords
import build.seer.sooth.bubble.takePlaces
import build.seer.sooth.take.Tidied
import build.seer.sooth.take.Words
import org.junit.Assert.assertEquals
import org.junit.Test

class LineWordsTest {
    @Test
    fun `should show what is tidied up as it would be typed, and the rest as it was heard`() {
        val settled = "so um hello\nthere now"
        val words = lineWords(Words(settled, "what comes", Tidied("Hello\nthere.", "so um hello\nthere".length)))
        val expected = listOf(
            LineWord("Hello", settled = true, above = true),
            LineWord("there.", settled = true, above = true),
            LineWord("now", settled = true, above = false),
            LineWord("what", settled = false, above = false),
            LineWord("comes", settled = false, above = false),
        )
        assertEquals(expected, words)
    }

    @Test
    fun `should have only the last words of a long take`() {
        val all = (0 until 200).map { "w$it" }
        val words = lineWords(Words(all.take(150).joinToString(" "), all.drop(150).joinToString(" ")))
        assertEquals(all.drop(140), words.map { it.text })
    }

    @Test
    fun `should have a space between words only where their language has one`() {
        fun line(settled: String, partial: String = "") =
            lineWords(Words(settled, partial)).joinToString("") { if (it.spaced) "${it.text}_" else it.text }
        assertEquals("明日_Threa_で会議を", line("明日 Threa で", "会議を"))
        assertEquals("send_it_to_Bo_", line("send it", "to Bo"))
    }

    @Test
    fun `should have no words before anything was heard`() {
        assertEquals(emptyList<LineWord>(), lineWords(Words()))
    }

    @Test
    fun `should give words the places of those that were there`() {
        fun places(shown: String, next: String) =
            takePlaces(shown.split(" ").filter { it.isNotEmpty() }, next.split(" "))
        assertEquals("a guess that goes on", listOf(0, 1, null), places("what come", "what comes next"))
        assertEquals("a guess that was wrong", listOf(0, null), places("sorry", "so I"))
        assertEquals("words that are left out", listOf(2, 4), places("so um I uh think", "I think"))
        assertEquals("another way to write them", listOf(0, 1, 2), places("hello there you", "Hello, there. You"))
        assertEquals("a number for a word", listOf(0, 1, 2, 3, 4), places("two milk and one tea", "2 milk and 1 tea"))
        assertEquals("more words than before", listOf(null, 0, 1), places("call bob", "please call Bob"))
        assertEquals("older ones that are gone", listOf(2, 3, null), places("a b c d", "c d e"))
        assertEquals("a changed one at the start", listOf(1, 2), places("um gonna go", "will go"))
        assertEquals("nothing yet", listOf(null), places("", "hello"))
    }
}
