package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Test

class CallNetworkChangeClassifierTest {
    private fun c(a: CallNetworkKind, b: CallNetworkKind) = CallNetworkChangeClassifier.classify(a, b)

    @Test
    fun sameNetworkIsNotAChange() {
        assertEquals(CallNetworkChange.NONE, c(CallNetworkKind.WIFI, CallNetworkKind.WIFI))
    }

    @Test
    fun wifiToCellularIsASwitch() {
        assertEquals(CallNetworkChange.SWITCHED, c(CallNetworkKind.WIFI, CallNetworkKind.CELLULAR))
        assertEquals(CallNetworkChange.SWITCHED, c(CallNetworkKind.CELLULAR, CallNetworkKind.WIFI))
    }

    @Test
    fun losingAndRegainingTheNetwork() {
        assertEquals(CallNetworkChange.LOST, c(CallNetworkKind.WIFI, CallNetworkKind.NONE))
        assertEquals(CallNetworkChange.RESTORED, c(CallNetworkKind.NONE, CallNetworkKind.CELLULAR))
    }
}
