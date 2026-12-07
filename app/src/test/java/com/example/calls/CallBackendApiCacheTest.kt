package com.example.calls

import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Test

/**
 * The heartbeat, the ring ack and the decline receiver all ask for an API object on their own.
 * Building a client per request meant a new connection pool and thread pool each time.
 */
class CallBackendApiCacheTest {

  @Test
  fun `the same backend URL gives the same client`() {
    val first = CallBackendApi.create("https://backend.example")
    val second = CallBackendApi.create("https://backend.example")
    assertSame("a second request must reuse the client", first, second)
    assertSame(
      "a trailing slash is the same backend",
      first,
      CallBackendApi.create("https://backend.example/")
    )
  }

  @Test
  fun `a different backend URL gets its own client`() {
    val one = CallBackendApi.create("https://one.example")
    val two = CallBackendApi.create("https://two.example")
    assertNotSame(one, two)
    assertSame(one, CallBackendApi.create("https://one.example"))
  }
}
