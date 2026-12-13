package com.example.ui

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The recruit path used to end in `res.getOrNull()!!`, and it sits behind the `agenciesEnabled`
 * gate, which no test could turn on - so the line was never executed by anything.
 *
 * This drives it with the gate open and the server unreachable: the point is that the failure is
 * reported to the host as a notice, and nothing throws. The action is an invite now rather than a
 * minted account, so the call is the invite one - the gate and the notice are what is under test.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class RecruitSubAgentNoticeTest {

    private lateinit var app: Application

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
    }

    @Test
    fun `a recruit that cannot reach the server reports a notice instead of throwing`() {
        val vm = AyerViewModel(app)
        vm.repository.setAgenciesEnabledForTesting(true)

        vm.inviteSubAgent("+201000000123")
        shadowOf(Looper.getMainLooper()).idle()

        val notice = vm.uiNotice.value
        assertNotNull("the recruit path has to tell the host something", notice)
        assertNotEquals(
            "the gate was still closed, so the recruit never ran",
            app.getString(R.string.vm_subagents_paused),
            notice
        )
    }
}
