package com.example.ui

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.example.R
import com.example.data.remote.FeatureFlagsDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The daily-missions button used to answer a switched-off feature with a points threshold.
 *
 * `AyerRepository.claimDailyMilestoneReward` returns false unconditionally, because server-side
 * milestone minting is disabled (WP-1 A1). The view model read that false as "not enough points"
 * and told the user to collect 100 engagement points, a number nothing had counted, while the card
 * above the button said the rewards were paused. The claim is not enabled here: only the message
 * changes, to the one the card already uses.
 *
 * This test fails on the tree before the fix: with mission rewards on, the notice came back as
 * `vm_daily_missions_min_points`.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MilestoneRewardNoticeTest {

    private val dispatcher = StandardTestDispatcher()

    /** The ViewModel the current test built, so [tearDown] can stop its work before Main goes back. */
    private lateinit var viewModel: AyerViewModel

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
    }

    @After
    fun tearDown() {
        if (this::viewModel.isInitialized) {
            runTest(dispatcher) { viewModel.workJobForTesting.cancelAndJoin() }
        }
        Dispatchers.resetMain()
    }

    @Test
    fun `the milestone button says the reward is unavailable, not that the user is short`() =
        runTest(dispatcher) {
            val app: Application = ApplicationProvider.getApplicationContext()
            viewModel = AyerViewModel(app)
            advanceUntilIdle()
            // Rewards on is the state that reached the lie: with the flag off the guard above the
            // repository call already answers "paused", so only a user the feature was switched on
            // for was told they were short of points.
            viewModel.repository.setFeatureFlagsForTesting(
                FeatureFlagsDto(missionRewardsEnabled = true)
            )

            viewModel.claimEngagementReward()
            advanceUntilIdle()

            assertEquals(
                app.getString(R.string.vm_missions_paused),
                viewModel.uiNotice.value
            )
            assertNotEquals(
                "the button told the user they were short of a points threshold nothing counted",
                app.getString(R.string.vm_daily_missions_min_points),
                viewModel.uiNotice.value
            )
        }

    @Test
    fun `with rewards off the button still answers with the paused notice`() = runTest(dispatcher) {
        val app: Application = ApplicationProvider.getApplicationContext()
        viewModel = AyerViewModel(app)
        advanceUntilIdle()
        viewModel.repository.setFeatureFlagsForTesting(FeatureFlagsDto(missionRewardsEnabled = false))

        viewModel.claimEngagementReward()
        advanceUntilIdle()

        assertEquals(app.getString(R.string.vm_missions_paused), viewModel.uiNotice.value)
    }
}
