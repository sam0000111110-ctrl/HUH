package com.example.analytics

/**
 * What an SDK actually receives: a name and a flat bag of parameters.
 *
 * Values are only ever [String], [Long] or [Boolean] because those are the three types every
 * analytics SDK accepts without conversion, and because they are the three that cannot carry a
 * document: a nested map or a list is how free text and structure sneak into an event.
 */
data class AnalyticsRecord(
  val name: String,
  val params: Map<String, Any>
)
