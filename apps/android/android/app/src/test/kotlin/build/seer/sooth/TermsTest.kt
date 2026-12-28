package build.seer.sooth

import build.seer.sooth.screen.findTerms
import build.seer.sooth.screen.needsSpace
import build.seer.sooth.take.CONTEXT_TERMS_MAX
import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class TermsTest {
    @Serializable
    private data class Case(val name: String, val texts: List<String>, val terms: List<String>)

    @Test
    fun `should find the terms that every app must when it reads the shared cases`() {
        val file = File(System.getProperty("sooth.repository"), "packages/protocol/test/screen-terms.json")
        for (case in Json.decodeFromString<List<Case>>(file.readText())) {
            assertEquals(case.name, case.terms, findTerms(case.texts.asSequence()))
        }
    }

    @Test
    fun `should stay within the protocol's limits when the screen is full of names`() {
        val terms = findTerms(sequenceOf("a".repeat(80) + "B") + generateSequence(0) { it + 1 }.map { "name_$it" })
        assertEquals(List(CONTEXT_TERMS_MAX) { "name_$it" }, terms)
    }

    @Test
    fun `should put a space first only when a word would touch what is before it`() {
        val spaced = listOf("word", "Done.", "yes,", "a)")
        val not = listOf("", "word ", "line\n", "(", "“", "path/")
        assertEquals(spaced, (spaced + not).filter { needsSpace(it, "Text") })
        assertEquals(false, needsSpace("word", ", and"))
    }
}
