package com.example.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H31. The send button priced a paid-media message with
 * `(priceStr.toIntOrNull() ?: 50).coerceAtLeast(1)`, so an emptied field and a value too large to
 * parse both sold the image at 50 coins - a price the seller never typed.
 *
 * The server refuses a price outside 1..1000 (firestore.rules:233-236), so the client's job is to
 * name no price rather than to invent one.
 */
class PaidMediaPriceTest {

    @Test
    fun anEmptyFieldNamesNoPrice() {
        assertNull(paidMediaPriceOrNull(""))
        assertNull(paidMediaPriceOrNull("   "))
    }

    @Test
    fun aValueThatIsNotANumberNamesNoPrice() {
        // The field filters to digits, but a paste or a future edit could still deliver this.
        assertNull(paidMediaPriceOrNull("12a"))
        assertNull(paidMediaPriceOrNull("99999999999999999999"))
    }

    @Test
    fun aPriceOutsideTheServersBoundNamesNoPrice() {
        assertNull(paidMediaPriceOrNull("0"))
        assertNull(paidMediaPriceOrNull("1001"))
    }

    @Test
    fun aTypedPriceIsThePrice() {
        assertEquals(1, paidMediaPriceOrNull("1"))
        assertEquals(50, paidMediaPriceOrNull("50"))
        assertEquals(1000, paidMediaPriceOrNull("1000"))
        assertEquals(75, paidMediaPriceOrNull(" 75 "))
    }
}
