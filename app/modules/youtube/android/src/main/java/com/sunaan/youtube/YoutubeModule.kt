package com.sunaan.youtube

import android.content.Context
import android.os.PowerManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class YoutubeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SunaanYoutube")

    OnCreate {
      val power = appContext.reactContext?.applicationContext?.getSystemService(Context.POWER_SERVICE) as? PowerManager
      val lock = power?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sunaan:songs")?.apply { setReferenceCounted(false) }
      // Lets go by itself: long enough to load a song and start it, never longer.
      Songs.stayAwake = { lock?.acquire(20_000) }
    }

    Function("url") { id: String -> Songs.url(id) }
    Function("prepare") { ids: List<String> -> Songs.prepare(ids) }

    // React Native stops JavaScript timers when the screen locks, unless a background task is running.
    Function("runInBackground") { task: String ->
      val react = appContext.reactContext as? ReactContext ?: return@Function
      UiThreadUtil.runOnUiThread {
        runCatching {
          HeadlessJsTaskContext.getInstance(react).startTask(HeadlessJsTaskConfig(task, Arguments.createMap(), 0, true))
        }
      }
    }
  }
}
