-keepattributes SourceFile,LineNumberTable
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Keep @Keep annotated classes and members (Firestore / Moshi models)
-keep class androidx.annotation.Keep
-keep @androidx.annotation.Keep class * { *; }
-keepclassmembers class * {
    @androidx.annotation.Keep *;
}

# App data models serialized via Moshi / Firestore / Room
-keep class com.example.data.model.** { *; }
-keep class com.example.calls.**Dto { *; }
-keep class com.example.calls.**Request* { *; }
-keep class com.example.calls.**Response* { *; }

# Kotlinx Coroutines & Serialization / Reflection
-keepnames class kotlinx.coroutines.internal.MainDispatcherFactory {}
-keepnames class kotlinx.coroutines.CoroutineExceptionHandler {}
-dontwarn kotlinx.coroutines.**

# Retrofit / OkHttp / Moshi
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn retrofit2.**
-keepclassmembers,allowshrinking,allowobfuscation interface * {
    @retrofit2.http.* <methods>;
}

# LiveKit native bindings. The org.webrtc rules that used to sit here went with the Google
# WebRTC artifact; livekit-android bundles its own org.webrtc classes under the livekit.
# prefix, and the ones this app uses directly (VideoFrame, VideoSink) are kept by R8 as
# reachable code, not by a blanket rule.
-keep class io.livekit.android.** { *; }
-dontwarn livekit.**

# Google Play Billing (when enabled)
-keep class com.android.billingclient.** { *; }
-dontwarn com.android.billingclient.**

# Release builds drop verbose/debug logging. Log.d and Log.v carry ICE candidates,
# stream ids, tokens and profile blobs into logcat, which any app with READ_LOGS
# access or a connected adb shell can read. Warnings and errors stay for field
# diagnostics; Crashlytics records the exceptions themselves.
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}
