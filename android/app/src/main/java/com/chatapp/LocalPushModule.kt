package com.chatapp

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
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
  fun getStableDeviceId(promise: Promise) {
    try {
      val id = Settings.Secure.getString(
        reactContext.contentResolver,
        Settings.Secure.ANDROID_ID
      )
      promise.resolve(id ?: "")
    } catch (err: Exception) {
      promise.reject("device", err.message, err)
    }
  }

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
  fun getLaunchChat(promise: Promise) {
    val pendingConv = pendingLaunchConv
    val pendingName = pendingLaunchName
    if (!pendingConv.isNullOrEmpty()) {
      pendingLaunchConv = null
      pendingLaunchName = null
      val map = Arguments.createMap()
      map.putString("conversationId", pendingConv)
      map.putString("otherUsername", pendingName ?: "Chat")
      promise.resolve(map)
      return
    }
    val intent = getCurrentActivity()?.intent
    val conv = intent?.getStringExtra(EXTRA_CONV)
      ?: intent?.getStringExtra("conversationId")
    if (conv.isNullOrEmpty()) {
      promise.resolve(null)
      return
    }
    val map = Arguments.createMap()
    map.putString("conversationId", conv)
    map.putString(
      "otherUsername",
      intent?.getStringExtra(EXTRA_NAME) ?: intent?.getStringExtra("otherUsername") ?: "Chat"
    )
    intent?.removeExtra(EXTRA_CONV)
    promise.resolve(map)
  }

  @ReactMethod
  fun show(
    title: String,
    body: String,
    conversationId: String?,
    otherUsername: String?,
    messageId: String?
  ) {
    val chatId = conversationId?.takeIf { it.isNotBlank() } ?: return
    val name = displayName(otherUsername ?: title)
    val text = body.trim().ifEmpty { "New message" }
    val lineId = messageId?.takeIf { it.isNotBlank() } ?: "${System.currentTimeMillis()}"
    val lines = history.getOrPut(chatId) { mutableListOf() }
    if (lines.none { it.id == lineId }) {
      lines.add(Line(lineId, text, System.currentTimeMillis()))
      while (lines.size > MAX_LINES) lines.removeAt(0)
    }
    names[chatId] = name
    postConversation(chatId, name, lines)
  }

  @ReactMethod
  fun cancel(conversationId: String?) {
    val chatId = conversationId?.takeIf { it.isNotBlank() } ?: return
    history.remove(chatId)
    names.remove(chatId)
    reactContext.getSystemService(NotificationManager::class.java)
      .cancel(chatId, 0)
  }

  @ReactMethod
  fun cancelAll() {
    history.clear()
    names.clear()
    reactContext.getSystemService(NotificationManager::class.java).cancelAll()
  }

  private fun postConversation(chatId: String, name: String, lines: List<Line>) {
    ensureChannel()
    val person = Person.Builder().setName(name).setKey(chatId).build()
    val style = NotificationCompat.MessagingStyle(person).setGroupConversation(false)
    for (line in lines) {
      style.addMessage(line.body, line.time, person)
    }
    val intent = Intent(reactContext, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra(EXTRA_CONV, chatId)
      putExtra(EXTRA_NAME, name)
    }
    val pending = PendingIntent.getActivity(
      reactContext,
      notifyId(chatId),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val last = lines.last()
    val notification = NotificationCompat.Builder(reactContext, CHANNEL_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(name)
      .setContentText(last.body)
      .setStyle(style)
      .setAutoCancel(true)
      .setNumber(lines.size)
      .setWhen(last.time)
      .setShowWhen(true)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setGroup(GROUP_KEY)
      .setContentIntent(pending)
      .build()
    reactContext.getSystemService(NotificationManager::class.java)
      .notify(chatId, 0, notification)
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      "Messages",
      NotificationManager.IMPORTANCE_HIGH
    )
    channel.description = "Chat messages"
    channel.enableVibration(true)
    channel.setShowBadge(true)
    reactContext.getSystemService(NotificationManager::class.java)
      .createNotificationChannel(channel)
  }

  companion object {
    const val CHANNEL_ID = "messages"
    const val GROUP_KEY = "chapp.messages"
    const val EXTRA_CONV = "conversationId"
    const val EXTRA_NAME = "otherUsername"
    private const val MAX_LINES = 20

    data class Line(val id: String, val body: String, val time: Long)

    private val history = HashMap<String, MutableList<Line>>()
    private val names = HashMap<String, String>()
    @Volatile
    var pendingLaunchConv: String? = null
    @Volatile
    var pendingLaunchName: String? = null

    fun stashLaunch(conversationId: String, otherUsername: String) {
      pendingLaunchConv = conversationId
      pendingLaunchName = otherUsername
    }

    fun displayName(raw: String): String {
      val s = raw.trim()
      return if (s.startsWith("@")) s.substring(1) else s.ifEmpty { "Someone" }
    }

    fun notifyId(conversationId: String): Int {
      val hashed = conversationId.hashCode()
      return if (hashed == 0) 1 else hashed
    }
  }
}

class LocalPushPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(LocalPushModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
