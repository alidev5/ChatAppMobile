package com.chatapp

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

class LocalPushModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "LocalPush"

  @ReactMethod
  fun getFcmToken(promise: Promise) {
    try {
      FirebaseApp.initializeApp(reactContext)
      FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
        if (!task.isSuccessful || task.result.isNullOrEmpty()) {
          val msg = task.exception?.message ?: "empty token"
          promise.reject("fcm", msg, task.exception)
        } else {
          promise.resolve(task.result)
        }
      }
    } catch (err: Exception) {
      promise.reject("fcm", err.message, err)
    }
  }

  @ReactMethod
  fun show(title: String, body: String, conversationId: String?, otherUsername: String?) {
    ensureChannel()
    val chatId = conversationId ?: "chat"
    val intent = Intent(reactContext, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra("conversationId", chatId)
      putExtra("otherUsername", otherUsername ?: "Chat")
    }
    val pending = PendingIntent.getActivity(
      reactContext,
      chatId.hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(reactContext, "messages")
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(reactContext).setPriority(Notification.PRIORITY_HIGH)
    }
    val notification = builder
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(body)
      .setAutoCancel(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setContentIntent(pending)
      .build()
    reactContext.getSystemService(NotificationManager::class.java)
      .notify(chatId.hashCode(), notification)
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(
      "messages",
      "Messages",
      NotificationManager.IMPORTANCE_HIGH
    )
    channel.description = "Chat messages"
    channel.enableVibration(true)
    reactContext.getSystemService(NotificationManager::class.java)
      .createNotificationChannel(channel)
  }
}

class LocalPushPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(LocalPushModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
