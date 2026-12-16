package com.example.data

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The bug this pins is not a wrong answer from a helper - it is that nothing in the app called the
 * route at all. `POST /api/auth/logout` existed, the server wrote a revocation mark when told to, and
 * no client ever told it, so a token captured before a sign-out kept working until it expired.
 *
 * A test of the helper alone would pass on that tree: the helper was new and correct, and the route
 * was never reached. So this reads the sign-out sequence itself and fails if the call is not in it,
 * if it is made after the credential it needs is gone, or if it is made without the bound that keeps
 * a dead network from holding the sign-out open. That is a source-level guard, which is what "is
 * anything calling this" needs; the behaviour on the wire is pinned by [SignOutRevocationTest].
 *
 * What it cannot see, so that nobody trusts it past that: it matches text, so a call that is
 * commented out still satisfies it. It pins presence, order and the use of the bounded helper, not
 * reachability. Closing that gap needs a device or a seam this module does not have yet.
 */
class SignOutCallerTest {

  private fun source(relative: String): String {
    val candidates = listOf(File(relative), File("app/$relative"), File("../app/$relative"))
    val file = candidates.firstOrNull { it.isFile }
      ?: throw AssertionError(
        "could not find $relative from ${File(".").absolutePath}; " +
          "this test reads the sources it guards, so it fails rather than passes when it cannot"
      )
    return file.readText()
  }

  @Test
  fun `the sign-out sequence tells the backend, before the credential is discarded`() {
    val viewModel = source("src/main/java/com/example/ui/AyerViewModel.kt")
    val start = viewModel.indexOf("fun logoutUser(")
    assertTrue("logoutUser is gone; the guard needs rewriting, not deleting", start >= 0)
    val body = viewModel.substring(start)

    val call = body.indexOf("notifyServerSignOut(")
    assertTrue(
      "logoutUser does not call notifyServerSignOut: the route has no caller again, " +
        "which is the hole H237 closed",
      call >= 0
    )

    val bounded = body.indexOf("notifySignOutWithin(")
    assertTrue(
      "logoutUser reaches the backend without notifySignOutWithin, so nothing holds the two-second " +
        "bound and a dead network holds the sign-out open",
      bounded >= 0
    )
    assertTrue(
      "the bounded helper is not the thing wrapping the call: the call runs unbounded",
      bounded < call
    )

    val discard = body.indexOf("auth?.signOut()")
    assertTrue("logoutUser no longer signs out of Firebase", discard >= 0)
    assertTrue(
      "the backend is told only after the credential is discarded, so the bearer it needs may be gone",
      call < discard
    )
  }

  @Test
  fun `the logout endpoint is not dead code`() {
    val api = source("src/main/java/com/example/data/remote/BackendPlatformApi.kt")
    assertTrue(
      "BackendPlatformApi no longer declares POST api/auth/logout",
      api.contains("@POST(\"api/auth/logout\")")
    )
    // The call can live in either repository file: the restructure moved it into the session one,
    // and this reads both rather than the one it happened to live in when the guard was written.
    // Exactly one, so a copy left behind in the old file fails as loudly as no call at all.
    val repositoryFiles = listOf(
      "src/main/java/com/example/data/repository/AyerRepository.kt",
      "src/main/java/com/example/data/repository/AyerRepositoryAuthSession.kt"
    ).map { source(it) }
    val callers = repositoryFiles.count { it.contains("postSignOutRevocation(") }
    assertTrue(
      "nothing in the repository calls postSignOutRevocation, so the endpoint has no caller",
      callers >= 1
    )
    assertTrue(
      "postSignOutRevocation is called from $callers repository files: the sign-out sequence has to " +
        "reach the endpoint exactly once, and a copy left behind in the old file is not a caller",
      callers == 1
    )
  }
}
