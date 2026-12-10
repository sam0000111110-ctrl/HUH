package com.example.data.local

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.UserProfile
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The age gate reads its profile from the database, not from the object the repository built, so a
 * reason that is mapped onto [UserProfile] but not stored comes back null on the screen and the
 * correction form is unreachable for every real user, however green a composable test that hands
 * the profile in directly is.
 *
 * This is the round trip that closes that gap: it writes the reason the way a profile sync does and
 * reads it back the way the screen does.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class UserProfileReasonRoundTripTest {

    private lateinit var db: AyerDatabase
    private lateinit var dao: UserDao

    @Before
    fun setUp() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        dao = db.userDao()
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun theLockReasonSurvivesTheWriteAndTheReadBack() = runBlocking {
        dao.insertUser(
            UserProfile(
                uid = "user-underage",
                underageLocked = true,
                underageLockedReason = "UNDERAGE_SUBMISSION",
            )
        )

        val readBack = dao.getUserProfileSync()

        assertTrue("the profile was not stored at all", readBack != null)
        assertEquals("the lock itself did not survive", true, readBack?.underageLocked)
        assertEquals(
            "the reason the lock is on did not survive the write, so the gate screen cannot tell " +
                "a correctable lock from a final one and offers no form",
            "UNDERAGE_SUBMISSION",
            readBack?.underageLockedReason,
        )
    }

    @Test
    fun aProfileWrittenWithoutAReasonReadsBackNull() = runBlocking {
        dao.insertUser(UserProfile(uid = "user-adult", ageVerified = true))

        val readBack = dao.getUserProfileSync()

        assertTrue("the profile was not stored at all", readBack != null)
        assertEquals("a profile with no lock must not gain a reason", null, readBack?.underageLockedReason)
    }
}
