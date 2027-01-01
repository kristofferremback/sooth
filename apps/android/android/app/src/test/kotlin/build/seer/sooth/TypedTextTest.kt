package build.seer.sooth

import build.seer.sooth.take.Change
import build.seer.sooth.take.Field
import build.seer.sooth.take.TypedText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

private const val SAID = "Can you post it in 3S? The door is open."

/** The same cases as in packages/client/test/typed-text.test.ts. */
class TypedTextTest {
    private fun field(text: String) = Field(text.substringBefore("|"), text.substringAfter("|", ""))

    /** What was found after each look, and when the text was gone. The looks are half a second apart. */
    private fun follow(said: String, first: String, looks: List<String>): List<String> {
        val text = checkNotNull(TypedText.find(said, field(first)))
        val found = mutableListOf<String>()
        for ((i, look) in looks.withIndex()) {
            val done = text.look(field(look), i * 500L)
            for (change in done ?: text.left()) found += "${change.heard} > ${change.written}"
            if (done == null) return found
        }
        return found
    }

    private fun times(count: Int, look: String) = List(count) { look }

    @Test
    fun `should find a word that was put in the place of another, once`() {
        val changed = times(9, "Can you post it in Threa? The door| is open.")
        assertEquals(listOf("3S > Threa"), follow(SAID, "$SAID|", changed))
        // With other text around it, and as several words.
        val said = "Ask cube control first."
        val around = times(5, "Hello Bo. Ask kubectl first.|  Bye for now.")
        assertEquals(listOf("cube control > kubectl"), follow(said, "Hello Bo. $said| Bye for now.", around))
        // Behind the full stop, the word is done.
        for (after in listOf(".|", "\n|")) {
            val last = times(5, "Post it in Threa$after")
            assertEquals(listOf("3S > Threa"), follow("Post it in 3S.", "Post it in 3S.|", last))
        }
    }

    @Test
    fun `should wait for a word that is still being written, unless the text is sent`() {
        val writing = listOf("Can you post it in |? The door is open.") +
            times(9, "Can you post it in Thr|? The door is open.")
        assertEquals(emptyList<String>(), follow(SAID, "$SAID|", writing))
        val written = times(2, "Can you post it in Threa|? The door is open.")
        assertEquals(listOf("3S > Threa"), follow(SAID, "$SAID|", writing + written + "|"))
        // Too fast to know that it was the whole word.
        assertEquals(emptyList<String>(), follow(SAID, "$SAID|", writing + written.first() + "|"))
    }

    @Test
    fun `should leave out what isn't a few words in the place of others`() {
        fun after(look: String) = follow(SAID, "$SAID|", times(9, look))
        val nothing = emptyList<String>()
        assertEquals(nothing, after("$SAID See you there.|"))
        assertEquals(nothing, after("Can you post it in 3S! The door is open.|"))
        assertEquals(nothing, after("Can you post it? The door is open.|"))
        assertEquals(nothing, after("Can you post it wherever you think that people will see it? The door is open.|"))
        assertEquals(nothing, after("Something else that someone wrote.|"))
        assertEquals(nothing, follow(SAID, "I like tea. $SAID|", times(9, "I like coffee. $SAID|")))
    }

    @Test
    fun `should never find anything in what is written around the text`() {
        fun around(vararg looks: String) = follow(
            SAID,
            "Meet me at the sound. $SAID| Bring the sound with you.",
            looks.flatMap { times(5, it) },
        )
        val nothing = emptyList<String>()
        assertEquals(nothing, around("Meet me at the stone|. $SAID Bring the sound with you."))
        assertEquals(nothing, around("Meet me at the sound. $SAID Bring the stone| with you."))
        assertEquals(nothing, around("Meet Threa|. $SAID Bring Threa."))
        assertEquals(nothing, around("Meet me at the sound. Well, $SAID| Bring the sound with you."))
        assertEquals(nothing, around("$SAID| Bring the sound with you.", "$SAID Threa|", "Threa $SAID|"))
        // An app that makes something else of the bullets has fewer words than were typed.
        val list = "We need:\n- milk\n- eggs\n- fresh bread"
        val shown = "We need:\nmilk\neggs\nfresh bread"
        val changed = times(5, "My pin - it is 9921 thanks|\n$shown")
        assertEquals(nothing, follow(list, "My pin - it is 4417 thanks\n$shown|", changed))
        // Only so much of a long text is read, and what that is moves along with the cursor.
        val long = List(700) { "word$it" }.joinToString(" ")
        fun read(at: Int) = "${long.substring(maxOf(0, at - 2_000), at)}|${long.drop(at).take(2_000)}"
        for (at in 1 until 40) {
            assertEquals(nothing, follow(long, read(long.length), times(5, read(long.length - at))))
        }
        val rest = " and then some more of it".repeat(100)
        val middle = times(5, "Post it to| Bo today.$rest")
        assertEquals(nothing, follow("Post it to Bo today.", "Post it to Bo today.|$rest", middle))
        // Nor right behind or in front of the word that they correct.
        val found = listOf("3S > Threa")
        for (more in listOf(" Bye now.|", " Bye now, and see you there|", " and more|", "\nBye|")) {
            assertEquals(found, follow("Post it in 3S.", "Post it in 3S.|", times(5, "Post it in Threa.$more")))
            assertEquals(found, follow("Post it in 3S", "Post it in 3S|", times(5, "Post it in Threa$more")))
        }
        for (more in listOf("Hello there.", "Hello. So")) {
            assertEquals(found, follow("3S is down.", "Hello. 3S is down.|", times(5, "$more Threa is down.|")))
        }
        // Not even together with one in the text.
        val both = around("Meet Bo. Can you post it in Threa? The door is open. Bring| tea.")
        assertEquals(listOf("3S > Threa"), both)
    }

    @Test
    fun `should not follow a text that isn't there`() {
        assertNull(TypedText.find(SAID, field("|")))
        assertNull(TypedText.find(SAID, field("Something else that someone wrote.|")))
        assertNotNull(TypedText.find("Yes.", field("Yes.|")))
    }

    @Test
    fun `should give the sentence that Sooth typed, and nothing from around it`() {
        val text = checkNotNull(TypedText.find(SAID, field("my secret $SAID|more of it")))
        val changed = field("my secret Can you post it in Threa? The door is open.|more of it")
        text.look(changed, 0)
        assertEquals(listOf(Change("3S", "Threa", "Can you post it in Threa?")), text.look(changed, 2_000))
    }
}
