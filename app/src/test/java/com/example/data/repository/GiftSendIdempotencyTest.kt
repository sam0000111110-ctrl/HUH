package com.example.data.repository

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AyerDatabase
import com.example.data.model.GiftItem
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BackendWalletDto
import com.example.data.remote.SendGiftRequestDto
import com.example.data.remote.SendGiftResponseDto
import java.io.IOException
import java.lang.reflect.Proxy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import retrofit2.Response

/**
 * What a gift costs when the answer goes missing.
 *
 * The server treats two requests with the same idempotency key as one gift: the second is answered
 * as a duplicate and nothing is charged twice. That only holds if the retry carries the first
 * request's key, and a key minted per tap made it a second gift. These tests hold the client to the
 * key belonging to the attempt.
 *
 * The wallet half is here too: the gift answer already carries the buyer's balance, so applying it
 * from the answer removes a GET /api/wallet/summary from the path between the tap and the animation.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class GiftSendIdempotencyTest {

    private val dispatcher = StandardTestDispatcher()
    private lateinit var app: Application
    private lateinit var db: AyerDatabase

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        app = ApplicationProvider.getApplicationContext()
        val direct = java.util.concurrent.Executor { it.run() }
        db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .setQueryExecutor(direct)
            .setTransactionExecutor(direct)
            .build()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
        db.close()
    }

    private fun gift() = GiftItem(
        id = "gift_rose",
        name = "Rose",
        pointsCost = 5,
        emoji = "🌹",
        soundEffectDesc = "chime"
    )

    /** The API the repository talks to, recording what each gift request carried. */
    private class RecordingApi(private val answer: (SendGiftRequestDto, Int) -> Response<SendGiftResponseDto>) {
        val called = mutableListOf<String>()
        val giftKeys = mutableListOf<String>()

        val api: BackendPlatformApi = Proxy.newProxyInstance(
            BackendPlatformApi::class.java.classLoader,
            arrayOf<Class<*>>(BackendPlatformApi::class.java)
        ) { proxy, method, args ->
            when (method.name) {
                "equals" -> proxy === args?.getOrNull(0)
                "hashCode" -> System.identityHashCode(proxy)
                "toString" -> "a BackendPlatformApi the test answers"
                "sendGift" -> {
                    val body = args!![1] as SendGiftRequestDto
                    called += "sendGift"
                    giftKeys += body.idempotencyKey
                    answer(body, giftKeys.size)
                }
                else -> {
                    called += method.name
                    throw AssertionError("unstubbed ${method.name}")
                }
            }
        } as BackendPlatformApi
    }

    private fun repository(api: BackendPlatformApi) = AyerRepository(
        context = app,
        userDao = db.userDao(),
        transactionDao = db.transactionDao(),
        notificationDao = db.notificationDao(),
        pendingWriteDao = db.pendingWriteDao(),
        callDao = db.callDao(),
        platformApi = api,
        bearerTokenProvider = { "test-token" }
    )

    private fun charged(balance: Int, duplicate: Boolean = false) = SendGiftResponseDto(
        senderWallet = BackendWalletDto(pointsBalance = balance),
        duplicate = duplicate,
        linePosted = true
    )

    private fun refusal() = Response.error<SendGiftResponseDto>(
        500,
        """{"error":"INTERNAL"}""".toResponseBody("application/json".toMediaType())
    )

    @Test
    fun `a gift whose answer never arrived is retried under the same key`() = runTest(dispatcher) {
        val api = RecordingApi { _, attempt ->
            if (attempt == 1) throw IOException("connection reset by peer") else Response.success(charged(95))
        }
        val repo = repository(api.api)

        val first = repo.sendGift(gift(), streamHost = "Host", recipientUid = "host_1", streamId = "stream_1")
        assertFalse("the first attempt has no answer, so it is not a success", first.sent)

        val retry = repo.sendGift(gift(), streamHost = "Host", recipientUid = "host_1", streamId = "stream_1")

        assertTrue("the retry lands", retry.sent)
        assertEquals(2, api.giftKeys.size)
        assertEquals(
            "the retry must be the same gift to the server, or the coins move twice",
            api.giftKeys[0],
            api.giftKeys[1]
        )
    }

    @Test
    fun `a gift the server answered does not own the next tap`() = runTest(dispatcher) {
        val api = RecordingApi { _, _ -> Response.success(charged(95)) }
        val repo = repository(api.api)

        assertTrue(repo.sendGift(gift(), streamHost = "Host", recipientUid = "host_1", streamId = "stream_1").sent)
        assertTrue(repo.sendGift(gift(), streamHost = "Host", recipientUid = "host_1", streamId = "stream_1").sent)

        assertEquals(2, api.giftKeys.size)
        assertNotEquals(
            "a second gift the person meant to send is charged as its own gift",
            api.giftKeys[0],
            api.giftKeys[1]
        )
    }

    @Test
    fun `a refusal ends the attempt, because nothing was charged`() = runTest(dispatcher) {
        val api = RecordingApi { _, attempt ->
            if (attempt == 1) refusal() else Response.success(charged(95))
        }
        val repo = repository(api.api)

        assertFalse(repo.sendGift(gift(), streamHost = "Host", recipientUid = "host_1", streamId = "stream_1").sent)
        assertTrue(repo.sendGift(gift(), streamHost = "Host", recipientUid = "host_1", streamId = "stream_1").sent)

        assertNotEquals(
            "a refusal is an answer: the retry is a new gift and the server decides it fresh",
            api.giftKeys[0],
            api.giftKeys[1]
        )
    }

    @Test
    fun `a duplicate answer is still the gift landing`() = runTest(dispatcher) {
        val api = RecordingApi { _, _ -> Response.success(charged(95, duplicate = true)) }
        val repo = repository(api.api)

        val result = repo.sendGift(gift(), streamHost = "Host", recipientUid = "host_1", streamId = "stream_1")

        assertTrue("the coins moved on the first attempt, so the gift stands", result.sent)
        assertTrue(result.duplicate)
    }

    @Test
    fun `the balance comes from the gift answer, not from a second request`() = runTest(dispatcher) {
        val api = RecordingApi { _, _ -> Response.success(charged(95)) }
        val repo = repository(api.api)

        assertTrue(repo.sendGift(gift(), streamHost = "Host", recipientUid = "host_1", streamId = "stream_1").sent)

        assertEquals("one request: the gift", listOf("sendGift"), api.called)
        assertEquals(
            "the balance on screen is the one the server answered with",
            95,
            db.userDao().getUserProfileSync()?.pointsBalance
        )
    }
}
