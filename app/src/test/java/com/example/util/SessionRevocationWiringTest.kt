package com.example.util

import com.example.calls.CallBackendApi
import com.example.calls.StreamHeartbeatSender
import com.example.calls.StreamReconnectSource
import com.example.data.SessionRevocationState
import com.example.data.remote.FriendsApi
import java.net.InetAddress
import java.net.ServerSocket
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Every client that talks to the backend with the session bearer notices a revocation.
 *
 * The guard used to be installed on the platform client only. Friends, the call backend and the two
 * stream clients all send the same bearer to the same server, so a revoked session went unnoticed
 * on exactly the lanes where it would sit longest: a call that keeps beating, a rejoin that keeps
 * failing, a friend request that keeps erroring.
 *
 * Each test drives the client that class actually builds - same builder, same interceptor order -
 * against a socket that answers the server's own `401 TOKEN_REVOKED`. Attestation is the one thing
 * replaced, because a unit test has no Play Integrity verdict; everything else is the real chain.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SessionRevocationWiringTest {

    private val noAttestation = Interceptor { chain -> chain.proceed(chain.request()) }

    @Test
    fun `the friends client reaches the guard`() {
        assertRefusalReachesTheGuard(FriendsApi.clientFor(noAttestation))
    }

    @Test
    fun `the call backend client reaches the guard`() {
        assertRefusalReachesTheGuard(CallBackendApi.clientFor(noAttestation))
    }

    @Test
    fun `the stream heartbeat client reaches the guard`() {
        assertRefusalReachesTheGuard(StreamHeartbeatSender.clientFor(noAttestation))
    }

    @Test
    fun `the stream rejoin client reaches the guard`() {
        assertRefusalReachesTheGuard(StreamReconnectSource.clientFor(noAttestation))
    }

    private fun assertRefusalReachesTheGuard(client: OkHttpClient) {
        val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val answering = Thread {
            runCatching {
                server.accept().use { socket ->
                    socket.soTimeout = 5_000
                    val reader = socket.getInputStream().bufferedReader()
                    // Read the head so the client has finished writing before the answer goes back.
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                    }
                    val body = "{\"error\":\"TOKEN_REVOKED\"}"
                    val head = "HTTP/1.1 401 Unauthorized\r\n" +
                        "Content-Type: application/json\r\n" +
                        "Content-Length: ${body.toByteArray().size}\r\n" +
                        "Connection: close\r\n\r\n"
                    socket.getOutputStream().apply {
                        write((head + body).toByteArray())
                        flush()
                    }
                }
            }
        }
        answering.isDaemon = true
        answering.start()
        try {
            val before = SessionRevocationState.revocations.value
            client.newCall(
                Request.Builder().url("http://127.0.0.1:${server.localPort}/api/anything").build()
            ).execute().use { response ->
                assertEquals("the server's own refusal, passed on untouched", 401, response.code)
            }
            assertTrue(
                "a refusal from this client must reach the same guard as the platform client",
                SessionRevocationState.revocations.value > before
            )
        } finally {
            server.close()
        }
    }
}
