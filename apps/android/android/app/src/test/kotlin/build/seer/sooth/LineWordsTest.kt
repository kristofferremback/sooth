package build.seer.sooth

import build.seer.sooth.bubble.LineWord
import build.seer.sooth.bubble.lineWords
import build.seer.sooth.take.Tidied
import build.seer.sooth.take.Words
import org.junit.Assert.assertEquals
import org.junit.Test

class LineWordsTest {
    @Test
    fun `should tell guesses, settled words and those already tidied apart`() {
        val settled = "so um hello\nthere now"
        val words = lineWords(Words(settled, "what comes", Tidied("Hello there", "so um hello\nthere".length)))
        val expected = listOf(
            LineWord(0, "so", settled = true, tidied = true),
            LineWord(1, "um", settled = true, tidied = true),
            LineWord(2, "hello", settled = true, tidied = true),
            LineWord(3, "there", settled = true, tidied = true),
            LineWord(4, "now", settled = true, tidied = false),
            LineWord(5, "what", settled = false, tidied = false),
            LineWord(6, "comes", settled = false, tidied = false),
        )
        assertEquals(expected, words)
    }

    @Test
    fun `should count settled words as tidied when nothing gets tidied`() {
        assertEquals(listOf(true, false), lineWords(Words("one", "two")).map { it.tidied })
    }

    @Test
    fun `should keep the place of every word when only the last ones are left of a long take`() {
        val all = (0 until 200).map { "w$it" }
        val words = lineWords(Words(all.take(150).joinToString(" "), all.drop(150).joinToString(" ")))
        assertEquals((140 until 200).map { it to "w$it" }, words.map { it.index to it.text })
    }

    @Test
    fun `should have no words before anything was heard`() {
        assertEquals(emptyList<LineWord>(), lineWords(Words()))
    }
}
