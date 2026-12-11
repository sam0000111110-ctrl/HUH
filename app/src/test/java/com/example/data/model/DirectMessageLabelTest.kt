package com.example.data.model

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The DM permission stored as `VERIFIED_VIP_ONLY` is enforced as "the sender is age-verified" and
 * nothing else: `evaluateDirectMessageGate` reads `isSenderVerified` for that branch, and the
 * private-message create rule in `firestore.rules` reads the `ageVerified` claim. Its label promised
 * VIP package buyers for as long as the state has existed, and the gate never read that: an
 * age-verified non-VIP was allowed, and a VIP who was not age-verified was refused.
 *
 * The decision was that the copy follows the code, so the label says 18+ verified only. This test is
 * what keeps it that way: it fails if the promise comes back in any of the ten locale files, or in
 * the enum's own Arabic text, which is what a missing resource falls back to.
 *
 * What it cannot do is pin the gate, and it should not be read as doing that. The function has no VIP
 * input, so adding `isSenderVip: Boolean = false` and OR-ing it into the branch would leave every
 * app-side test green, this one included. The case in `firestore.test.js` is the one that pins the
 * enforcement, because it can present a `vipActive` claim without `ageVerified` and assert that the
 * send is still refused.
 */
class DirectMessageLabelTest {

  private val locales = listOf(
    "values",
    "values-de",
    "values-en",
    "values-es",
    "values-fr",
    "values-hi",
    "values-in",
    "values-pt",
    "values-ru",
    "values-tr"
  )

  private fun source(relative: String): String {
    val candidates = listOf(File(relative), File("app/$relative"), File("../app/$relative"))
    val file = candidates.firstOrNull { it.isFile }
      ?: throw AssertionError(
        "could not find $relative from ${File(".").absolutePath}; " +
          "this test reads the copy it guards, so it fails rather than passes when it cannot"
      )
    return file.readText()
  }

  private fun stringValue(xml: String, name: String, where: String): String {
    val match = Regex("<string name=\"$name\"[^>]*>(.*?)</string>").find(xml)
    assertTrue("$where has no $name, so the label falls back to the enum's Arabic text", match != null)
    return match!!.groupValues[1]
  }

  @Test
  fun `no locale promises VIP buyers on the permission the gate checks by age`() {
    for (locale in locales) {
      val xml = source("src/main/res/$locale/strings.xml")
      for (key in listOf("dm_verified_vip_title", "dm_verified_vip_desc")) {
        val text = stringValue(xml, key, "$locale/strings.xml")
        assertFalse(
          "$locale/strings.xml $key still promises VIP: \"$text\". The gate reads age " +
            "verification only, so the label has to say that and nothing more.",
          text.contains("VIP", ignoreCase = true)
        )
      }
    }
  }

  @Test
  fun `the enum's own fallback copy promises no VIP either`() {
    val models = source("src/main/java/com/example/data/model/Models.kt")
    val entry = models.lines().firstOrNull { it.contains("VERIFIED_VIP_ONLY(") }
    assertTrue(
      "VERIFIED_VIP_ONLY is no longer a one-line entry in Models.kt; rewrite this guard rather than delete it",
      entry != null
    )
    for (text in Regex("\"([^\"]*)\"").findAll(entry!!).map { it.groupValues[1] }) {
      assertFalse(
        "the enum fallback copy still promises VIP: \"$text\"",
        text.contains("VIP", ignoreCase = true)
      )
    }
  }
}
