package build.seer.sooth

import build.seer.sooth.screen.fitted
import build.seer.sooth.take.isRightToLeft
import build.seer.sooth.take.joinPieces
import build.seer.sooth.take.splitWords
import org.junit.Assert.assertEquals
import org.junit.Test

/** The same cases as in packages/client/test/writing.test.ts, without what takes Android's dictionary. */
class WritingTest {
    @Test
    fun `should split a text into words without losing any of it`() {
        assertEquals(listOf("Hello, ", "there.\n", "You"), splitWords("Hello, there.\nYou"))
        for (text in listOf("我们明天去北京。", "明日 Threa で「会議」をします。", "พรุ่งนี้เราจะไปกรุงเทพ", "안녕하세요 반갑습니다")) {
            assertEquals(text, splitWords(text).joinToString(""))
        }
        assertEquals(listOf("明日、", "Threa"), splitWords("明日、Threa"))
    }

    @Test
    fun `should put a space only where the language has one`() {
        assertEquals("so hello there", joinPieces(listOf("so", "", "hello", "there")))
        assertEquals("明日は会議です。Threaで", joinPieces(listOf("明日は", "会議です。", "Threa", "で")))
        assertEquals("元気です", fitted("元気です", "今日は。", ""))
        assertEquals(" كيف الحال", fitted("كيف الحال", "مرحبا", ""))
        assertEquals("؟", fitted("؟", "مرحبا", ""))
    }

    @Test
    fun `should go the way of the first letter`() {
        val texts = listOf("مرحبا Bo", "2. שלום", "Hello مرحبا", "123", "")
        assertEquals(listOf(true, true, false, false, false), texts.map(::isRightToLeft))
    }
}
