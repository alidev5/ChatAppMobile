package com.chatapp

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.google.firebase.FirebaseApp

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          add(LocalPushPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    try {
      FirebaseApp.initializeApp(this)
    } catch (_: Exception) {
      // google-services.json missing — FCM stays off
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(NotificationManager::class.java)
      try {
        manager.deleteNotificationChannel("messages")
      } catch (_: Exception) {
        // old channel may not exist
      }
      val channel = NotificationChannel(
        "messages_v2",
        "Messages",
        NotificationManager.IMPORTANCE_HIGH
      )
      channel.description = "Chat messages"
      channel.enableVibration(true)
      channel.setShowBadge(true)
      channel.lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
      manager.createNotificationChannel(channel)
    }
    loadReactNative(this)
  }
}
