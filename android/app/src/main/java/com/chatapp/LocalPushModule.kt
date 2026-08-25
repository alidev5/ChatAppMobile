package com.chatapp

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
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
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlin.concurrent.thread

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
  fun setPushAuth(apiUrl: String, accessToken: String) {
    saveAuth(reactContext, apiUrl, accessToken)
  }

  @ReactMethod
  fun clearPushAuth() {
    clearAuth(reactContext)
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
      map.putString("otherUsername", pendingName ?: "Someone")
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
      intent?.getStringExtra(EXTRA_NAME) ?: intent?.getStringExtra("otherUsername") ?: "Someone"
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
    showFromPush(
      reactContext,
      title,
      body,
      conversationId,
      otherUsername,
      messageId
    )
  }

  @ReactMethod
  fun cancel(conversationId: String?) {
    val chatId = conversationId?.takeIf { it.isNotBlank() } ?: return
    loadPersisted(reactContext)
    history.remove(chatId)
    names.remove(chatId)
    persist(reactContext)
    reactContext.getSystemService(NotificationManager::class.java)
      .cancel(chatId, 0)
  }

  @ReactMethod
  fun cancelAll() {
    loadPersisted(reactContext)
    history.clear()
    names.clear()
    persist(reactContext)
    reactContext.getSystemService(NotificationManager::class.java).cancelAll()
  }

  companion object {
    const val CHANNEL_ID = "messages"
    const val EXTRA_CONV = "conversationId"
    const val EXTRA_NAME = "otherUsername"
    private const val MAX_LINES = 20
    private const val PREFS = "chapp.localpush"
    private const val PREFS_KEY = "history"
    private const val AUTH_API = "apiUrl"
    private const val AUTH_TOKEN = "accessToken"

    data class Line(val id: String, val body: String, val time: Long)

    private val history = HashMap<String, MutableList<Line>>()
    private val names = HashMap<String, String>()
    @Volatile
    private var historyLoaded = false
    @Volatile
    var pendingLaunchConv: String? = null
    @Volatile
    var pendingLaunchName: String? = null
    @Volatile
    var appForeground = false

    fun stashLaunch(conversationId: String, otherUsername: String) {
      pendingLaunchConv = conversationId
      pendingLaunchName = otherUsername
    }

    fun displayName(raw: String): String {
      val s = raw.trim().removePrefix("@").trim()
      if (s.isEmpty() || s.equals("Chat", ignoreCase = true)) return "Someone"
      return s
    }

    fun notifyId(conversationId: String): Int {
      val hashed = conversationId.hashCode()
      return if (hashed == 0) 1 else hashed
    }

    fun saveAuth(context: Context, apiUrl: String, accessToken: String) {
      context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .edit()
        .putString(AUTH_API, apiUrl)
        .putString(AUTH_TOKEN, accessToken)
        .apply()
    }

    fun clearAuth(context: Context) {
      context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .edit()
        .remove(AUTH_API)
        .remove(AUTH_TOKEN)
        .apply()
    }

    fun showFromPush(
      context: Context,
      title: String,
      body: String,
      conversationId: String?,
      otherUsername: String?,
      messageId: String?
    ) {
      val app = context.applicationContext
      val chatId = conversationId?.takeIf { it.isNotBlank() } ?: return
      loadPersisted(app)
      val name = displayName(otherUsername ?: title)
      val text = body.trim().ifEmpty { "New message" }
      val lineId = messageId?.takeIf { it.isNotBlank() } ?: "${System.currentTimeMillis()}"
      val lines = history.getOrPut(chatId) { mutableListOf() }
      if (lines.none { it.id == lineId }) {
        lines.add(Line(lineId, text, System.currentTimeMillis()))
        while (lines.size > MAX_LINES) lines.removeAt(0)
      }
      names[chatId] = name
      persist(app)
      postConversation(app, chatId, name, lines)
    }

    fun ackDelivered(context: Context, messageId: String) {
      if (messageId.isBlank()) return
      val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val api = prefs.getString(AUTH_API, "")?.trim().orEmpty().trimEnd('/')
      val token = prefs.getString(AUTH_TOKEN, "")?.trim().orEmpty()
      if (api.isEmpty() || token.isEmpty()) return
      thread(name = "chapp-delivered") {
        var conn: HttpURLConnection? = null
        try {
          val encoded = URLEncoder.encode(messageId, "UTF-8")
          val url = URL("$api/messages/$encoded/delivered")
          conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Content-Type", "application/json")
            connectTimeout = 15000
            readTimeout = 15000
          }
          conn.responseCode
        } catch (_: Exception) {
          // Best-effort; opening the app still catch-up delivers.
        } finally {
          conn?.disconnect()
        }
      }
    }

    private fun postConversation(context: Context, chatId: String, name: String, lines: List<Line>) {
      if (lines.isEmpty()) return
      ensureChannel(context)
      val last = lines.last()
      val stacked = lines.takeLast(6).joinToString("\n") { it.body }
      val style = NotificationCompat.BigTextStyle()
        .setBigContentTitle(name)
        .bigText(stacked)
      val intent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        putExtra(EXTRA_CONV, chatId)
        putExtra(EXTRA_NAME, name)
      }
      val pending = PendingIntent.getActivity(
        context,
        notifyId(chatId),
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val notification = NotificationCompat.Builder(context, CHANNEL_ID)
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
        .setContentIntent(pending)
        .build()
      context.getSystemService(NotificationManager::class.java)
        .notify(chatId, 0, notification)
    }

    private fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Messages",
        NotificationManager.IMPORTANCE_HIGH
      )
      channel.description = "Chat messages"
      channel.enableVibration(true)
      channel.setShowBadge(true)
      context.getSystemService(NotificationManager::class.java)
        .createNotificationChannel(channel)
    }

    private fun prefs(context: Context) =
      context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun loadPersisted(context: Context) {
      if (historyLoaded) return
      historyLoaded = true
      val raw = prefs(context).getString(PREFS_KEY, null) ?: return
      try {
        val root = JSONObject(raw)
        val keys = root.keys()
        while (keys.hasNext()) {
          val chatId = keys.next()
          val obj = root.optJSONObject(chatId) ?: continue
          names[chatId] = obj.optString("name", "Someone")
          val arr = obj.optJSONArray("lines") ?: JSONArray()
          val lines = mutableListOf<Line>()
          for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val id = item.optString("id")
            val body = item.optString("body")
            if (id.isEmpty() || body.isEmpty()) continue
            lines.add(Line(id, body, item.optLong("time", System.currentTimeMillis())))
          }
          if (lines.isNotEmpty()) history[chatId] = lines
        }
      } catch (_: Exception) {
        // Corrupt cache — start fresh.
      }
    }

    private fun persist(context: Context) {
      val root = JSONObject()
      for ((chatId, lines) in history) {
        val arr = JSONArray()
        for (line in lines) {
          arr.put(
            JSONObject()
              .put("id", line.id)
              .put("body", line.body)
              .put("time", line.time)
          )
        }
        root.put(
          chatId,
          JSONObject()
            .put("name", names[chatId] ?: "Someone")
            .put("lines", arr)
        )
      }
      prefs(context).edit().putString(PREFS_KEY, root.toString()).apply()
    }
  }
}

class LocalPushPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(LocalPushModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
