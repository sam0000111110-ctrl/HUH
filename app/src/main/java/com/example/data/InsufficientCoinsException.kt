package com.example.data

/**
 * The server refused a spend because the balance is short.
 *
 * A short balance is not a failure to apologise for: it is the one spend error with an action behind
 * it, so the UI turns this into the "add coins" prompt that opens the store, instead of a notice that
 * ends the flow. The server owns the decision; this only carries it.
 */
class InsufficientCoinsException(message: String, val code: String = CODE) :
    IllegalStateException(message) {
    companion object {
        const val CODE = "INSUFFICIENT_COINS"
    }
}

/**
 * Turns a refused spend response into the exception the UI branches on.
 *
 * [code] is the server's machine code, [message] its own sentence (the app shows it as sent), and
 * [fallback] is used when the server sent no sentence at all.
 */
internal fun spendFailure(code: String, message: String, fallback: () -> String): Throwable {
    val text = message.ifBlank { fallback() }
    return if (code.equals(InsufficientCoinsException.CODE, ignoreCase = true)) {
        InsufficientCoinsException(text)
    } else {
        IllegalStateException(text)
    }
}
