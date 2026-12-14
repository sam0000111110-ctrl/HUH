package com.example.ui.components

import com.example.data.model.UserProfile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The caller side of the gender field: what the edit-account dialog saves when the profile has no
 * gender and the person never chose one.
 *
 * `ProfileGenderFieldTest` renders the component alone, so a dialog that defaulted a blank profile
 * to FEMALE kept all four of its cases green - the component was never asked about a profile, only
 * about a value handed to it. These pin the two functions the dialog uses to get from the stored
 * profile to the saved payload.
 */
class EditAccountDraftTest {

    private val blankProfile = UserProfile(id = 1L, uid = "uid_1", name = "sam", country = "EG", gender = "")

    /** A profile with no gender drafts nothing, and the save carries nothing. */
    @Test
    fun `a blank profile saves no gender`() {
        val draft = editAccountDraftFrom(blankProfile)
        assertEquals("", draft.gender)
        assertEquals("", editAccountPayload(draft, blankProfile).gender)
    }

    /** A gender the person chose is the gender the save carries. */
    @Test
    fun `a chosen gender is the one saved`() {
        val draft = editAccountDraftFrom(blankProfile).withGender(GENDER_FEMALE)
        assertEquals(GENDER_FEMALE, editAccountPayload(draft, blankProfile).gender)
    }

    /** Clearing a declared gender saves the empty string rather than falling back to the stored one. */
    @Test
    fun `clearing a declared gender saves the empty string`() {
        val declared = blankProfile.copy(gender = GENDER_MALE)
        val draft = editAccountDraftFrom(declared).withGender(GENDER_UNSET)
        assertEquals(GENDER_UNSET, editAccountPayload(draft, declared).gender)
    }

    /** Control: the other fields do fall back to the stored value, so gender's behaviour is a choice. */
    @Test
    fun `a blank name still saves the stored name`() {
        val draft = editAccountDraftFrom(blankProfile).copy(name = "", country = "")
        val payload = editAccountPayload(draft, blankProfile)
        assertEquals("sam", payload.name)
        assertEquals("EG", payload.country)
    }

    /**
     * Every value in a draft has to be stated, so no caller can leave the gender out and have an
     * empty declaration invented for it.
     *
     * The cases above pin what the two functions do with the values they are given; this one pins the
     * shape that keeps a caller from giving no value at all. Kotlin compiles a defaulted constructor
     * parameter into a second, synthetic constructor carrying a `DefaultConstructorMarker`; with no
     * defaults there is no such constructor, so this reddens the moment a default comes back.
     */
    @Test
    fun `the draft cannot be built without stating every value`() {
        val defaulted = EditAccountDraft::class.java.declaredConstructors.filter { constructor ->
            constructor.parameterTypes.any { it.name == "kotlin.jvm.internal.DefaultConstructorMarker" }
        }
        assertTrue(
            "a defaulted parameter would let a save carry a gender nobody chose: $defaulted",
            defaulted.isEmpty()
        )
    }
}
