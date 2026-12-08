package com.example.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * H38. The console's commission slider was a client constant 5..35, unrelated to the config it
 * writes. The server's rule (backend/src/ledgerStore.js:445-470) is: agent rate 5..50, and
 * host + agent <= 100 - minPlatformPercent. So 35 is right only while the host sits at 50.
 */
class AgentCommissionRangeTest {

    @Test
    fun theCeilingFollowsTheHostRate() {
        // The default config: host 50, platform floor 15, so the agent can have 35.
        assertEquals(35, agentCommissionCeiling(hostPercent = 50, minPlatformPercent = 15))
        // A lower host rate leaves more room, up to the server's own cap of 50.
        assertEquals(50, agentCommissionCeiling(hostPercent = 10, minPlatformPercent = 15))
        assertEquals(45, agentCommissionCeiling(hostPercent = 40, minPlatformPercent = 15))
        // A higher host rate leaves less: the old slider offered 35 here and the server refused it.
        assertEquals(25, agentCommissionCeiling(hostPercent = 60, minPlatformPercent = 15))
        assertEquals(10, agentCommissionCeiling(hostPercent = 75, minPlatformPercent = 15))
    }

    @Test
    fun thePlatformFloorIsWhatSetsTheRoom() {
        // Raising the platform's own floor squeezes the agent's ceiling.
        assertEquals(30, agentCommissionCeiling(hostPercent = 50, minPlatformPercent = 20))
        assertEquals(25, agentCommissionCeiling(hostPercent = 50, minPlatformPercent = 25))
    }

    @Test
    fun aConfigWithNoRoomKeepsTheServerFloor() {
        // Nothing left for the agent: the range collapses to the floor rather than inverting.
        assertEquals(5, agentCommissionCeiling(hostPercent = 75, minPlatformPercent = 30))
        assertEquals(5, agentCommissionCeiling(hostPercent = 90, minPlatformPercent = 15))
    }
}
