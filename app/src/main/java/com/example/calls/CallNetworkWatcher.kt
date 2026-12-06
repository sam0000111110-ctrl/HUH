package com.example.calls

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.util.Log

/** What kind of link the phone is on. Only the kind is kept, never an address or a network name. */
enum class CallNetworkKind { WIFI, CELLULAR, OTHER, NONE }

/** What a change in the default network means for a call in progress. */
enum class CallNetworkChange { NONE, SWITCHED, LOST, RESTORED }

/**
 * Pure decision, so it is testable without a phone: given the previous and the new kind of
 * network, did something happen that a live call should react to?
 */
object CallNetworkChangeClassifier {
    fun classify(previous: CallNetworkKind, current: CallNetworkKind): CallNetworkChange = when {
        previous == current -> CallNetworkChange.NONE
        current == CallNetworkKind.NONE -> CallNetworkChange.LOST
        previous == CallNetworkKind.NONE -> CallNetworkChange.RESTORED
        else -> CallNetworkChange.SWITCHED
    }
}

/**
 * Starts the recovery observation the moment the phone changes network during a call,
 * instead of waiting for the media layer to notice. Runs only when the server turned
 * `networkChangeTrigger` on. It never ends a call and never touches media: LiveKit's own
 * SDK still does the reconnect. This only starts the timers, the breaker and the honest
 * message earlier.
 */
object CallNetworkWatcher {
    private const val TAG = "CallNetworkWatcher"

    private var manager: ConnectivityManager? = null
    private var callback: ConnectivityManager.NetworkCallback? = null
    private var lastKind = CallNetworkKind.OTHER
    private var callId: String? = null

    fun isEnabled(): Boolean = CallReliabilityRuntime.isOn { it.networkChangeTrigger }

    /**
     * Whether the phone's current default network is cellular.
     *
     * A plain check, not part of the watcher: the data-saver flag needs to know the link type even
     * when `networkChangeTrigger` is off. False when it cannot be told, because capping a Wi-Fi call
     * on a guess would cost quality for nothing.
     */
    fun isOnMobileData(context: Context): Boolean = try {
        val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val network = cm?.activeNetwork
        val caps = network?.let { cm?.getNetworkCapabilities(it) }
        caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true
    } catch (t: Throwable) {
        false
    }

    fun start(context: Context, callId: String) {
        if (callId.isBlank() || !isEnabled()) return
        stop()
        try {
            val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            this.callId = callId
            this.manager = cm
            lastKind = kindOf(cm, cm.activeNetwork)
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = handle(kindOf(cm, network))
                override fun onLost(network: Network) = handle(CallNetworkKind.NONE)
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) =
                    handle(kindOf(capabilities))
            }
            cm.registerDefaultNetworkCallback(cb)
            callback = cb
        } catch (t: Throwable) {
            // A watcher problem must never affect the call.
            Log.w(TAG, "network watcher not started: ${t.message}")
        }
    }

    fun stop() {
        try {
            callback?.let { manager?.unregisterNetworkCallback(it) }
        } catch (t: Throwable) {
            Log.w(TAG, "network watcher stop warning: ${t.message}")
        }
        callback = null
        manager = null
        callId = null
    }

    @Synchronized
    private fun handle(current: CallNetworkKind) {
        val id = callId ?: return
        val change = CallNetworkChangeClassifier.classify(lastKind, current)
        lastKind = current
        if (change == CallNetworkChange.NONE) return
        Log.i(TAG, "network change $change during call $id")
        if (change == CallNetworkChange.SWITCHED || change == CallNetworkChange.LOST) {
            CallRecoveryRuntime.start(id)
        }
    }

    private fun kindOf(cm: ConnectivityManager, network: Network?): CallNetworkKind {
        if (network == null) return CallNetworkKind.NONE
        val caps = try { cm.getNetworkCapabilities(network) } catch (t: Throwable) { null } ?: return CallNetworkKind.NONE
        return kindOf(caps)
    }

    private fun kindOf(caps: NetworkCapabilities): CallNetworkKind = when {
        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> CallNetworkKind.WIFI
        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> CallNetworkKind.CELLULAR
        else -> CallNetworkKind.OTHER
    }
}
