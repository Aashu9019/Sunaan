package com.sunaan.volume

import android.content.Context
import android.database.ContentObserver
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.roundToInt

// The phone's own media volume as 0..1, so the in-app control and the side buttons always agree.
class VolumeModule : Module() {
  private val stream = AudioManager.STREAM_MUSIC
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val audio: AudioManager
    get() = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  private var observer: ContentObserver? = null
  private var last = -1

  private fun min() = if (Build.VERSION.SDK_INT >= 28) audio.getStreamMinVolume(stream) else 0

  private fun level(): Double {
    val lo = min()
    val hi = audio.getStreamMaxVolume(stream)
    return if (hi > lo) (audio.getStreamVolume(stream) - lo).toDouble() / (hi - lo) else 0.0
  }

  private fun stopWatching() {
    observer?.let { appContext.reactContext?.contentResolver?.unregisterContentObserver(it) }
    observer = null
  }

  override fun definition() = ModuleDefinition {
    Name("SunaanVolume")
    Events("onChange")

    Function("get") { level() }

    Function("set") { value: Double ->
      val lo = min()
      val hi = audio.getStreamMaxVolume(stream)
      val v = value.coerceIn(0.0, 1.0)
      var step = lo + (v * (hi - lo)).roundToInt()
      if (v > 0.0 && step == lo && hi > lo) step = lo + 1 // only a true zero is silent
      if (step != audio.getStreamVolume(stream)) audio.setStreamVolume(stream, step, 0)
    }

    OnStartObserving("onChange") {
      stopWatching()
      last = audio.getStreamVolume(stream)
      val o = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) {
          if (appContext.reactContext == null) return
          val now = audio.getStreamVolume(stream)
          if (now == last) return
          last = now
          sendEvent("onChange", mapOf("value" to level()))
        }
      }
      context.contentResolver.registerContentObserver(Settings.System.CONTENT_URI, true, o)
      observer = o
    }

    OnStopObserving("onChange") { stopWatching() }
    OnDestroy { stopWatching() }
  }
}
