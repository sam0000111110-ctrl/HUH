package com.example.data.model

/**
 * The four things the sign-in sync reads off a FirebaseUser, and nothing else.
 *
 * The SDK object cannot cross into the code that has the decisions in it: [com.google.firebase.auth.FirebaseUser]
 * is an abstract class with no constructor a test can build (22 abstract members, several typed by
 * Firebase's own obfuscated internals) and this module carries no mocking library, so any function
 * that takes one is a function no unit test can call. Both the repository's sign-in sync and
 * [com.example.data.remote.FirestoreChatService.syncUserOnSignIn] read exactly these four fields, so
 * they take this instead and the FirebaseUser is read once, at the edge, where the app is allowed to
 * depend on it.
 *
 * `photoUrl` is the string, not `Uri`: every use of it on either side is `.toString()`, and a Uri in
 * here would drag an Android type into a value that is otherwise plain data.
 */
data class SignedInAccount(
    val uid: String,
    val displayName: String?,
    val email: String?,
    val photoUrl: String?
)
