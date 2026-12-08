package com.example.calls

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.util.Log

/**
 * The call torch, on Android's own camera service.
 *
 * This used to live inside `WebRTCManager`, which meant the torch depended on a WebRTC
 * implementation it never used: `setTorchMode` is a system call. It is its own small class now so
 * the torch survives the WebRTC library going away, and so a failure has one place to be reported.
 *
 * Every call reports what actually happened. `setTorchMode` can fail with `CAMERA_IN_USE` when
 * another client holds the camera, and it cannot work at all on a device with no flash unit; in
 * both cases the caller must show the torch as off rather than as on.
 */
class CallTorchController(private val context: Context) {

    private var torchOn = false
    private var torchCameraId: String? = null

    fun isOn(): Boolean = torchOn

    /**
     * Turns the torch on or off. Returns whether the hardware is now in the requested state.
     *
     * [frontCameraActive] is the caller's own rule: the torch belongs to the rear camera, so asking
     * for it while the front camera is selected is refused here rather than passed to the service.
     */
    fun setTorch(enabled: Boolean, frontCameraActive: Boolean): Boolean {
        if (enabled && frontCameraActive) {
            Log.w(TAG, "Torch refused: the front camera is active and the torch is a rear-camera light")
            torchOn = false
            return false
        }
        if (!enabled && !torchOn) return true
        val cameraId = torchCameraId ?: findBackCameraWithFlash()
        if (cameraId == null) {
            Log.w(TAG, "Torch unavailable: no rear camera with a flash unit on this device")
            torchOn = false
            return false
        }
        val manager = context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
        if (manager == null) {
            Log.w(TAG, "Torch unavailable: no CAMERA_SERVICE on this device")
            torchOn = false
            return false
        }
        return try {
            manager.setTorchMode(cameraId, enabled)
            torchCameraId = cameraId
            torchOn = enabled
            true
        } catch (t: Throwable) {
            // The common real failure: another client holds the camera, which is the normal state
            // during a call because LiveKit's capturer owns it.
            Log.w(TAG, "Torch ${if (enabled) "on" else "off"} failed for camera $cameraId: ${t.message}", t)
            torchOn = false
            false
        }
    }

    /** Turns the torch off if it is on. Called on teardown so a call cannot leave it lit. */
    fun release() {
        if (torchOn) setTorch(enabled = false, frontCameraActive = false)
        torchOn = false
        torchCameraId = null
    }

    private fun findBackCameraWithFlash(): String? = try {
        val manager = context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
        manager?.cameraIdList?.firstOrNull { id ->
            val characteristics = manager.getCameraCharacteristics(id)
            characteristics.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true &&
                characteristics.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
        }
    } catch (t: Throwable) {
        Log.w(TAG, "Torch: could not enumerate cameras: ${t.message}", t)
        null
    }

    private companion object {
        const val TAG = "CallTorchController"
    }
}
