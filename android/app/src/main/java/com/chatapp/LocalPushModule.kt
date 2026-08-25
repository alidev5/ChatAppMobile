package com.chatapp

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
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
  fun prefetchNow(messageId: String?) {
    prefetchMessage(reactContext, messageId)
  }

  @ReactMethod
  fun stashPrefetchedJson(body: String?) {
    if (!body.isNullOrBlank()) stashPrefetch(reactContext, body)
  }

  @ReactMethod
  fun takePrefetchedMessages(promise: Promise) {
    try {
      promise.resolve(takePrefetchJson(reactContext))
    } catch (err: Exception) {
      promise.resolve("[]")
    }
  }

  @ReactMethod
  fun getLaunchChat(promise: Promise) {
    val pendingConv = pendingLaunchConv
    val pendingName = pendingLaunchName
    val pendingMsg = pendingLaunchMsg
    if (!pendingConv.isNullOrEmpty()) {
      pendingLaunchConv = null
      pendingLaunchName = null
      pendingLaunchMsg = null
      val map = Arguments.createMap()
      map.putString("conversationId", pendingConv)
      map.putString("otherUsername", pendingName ?: "Someone")
      if (!pendingMsg.isNullOrEmpty()) map.putString("messageId", pendingMsg)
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
    val msg = intent?.getStringExtra(EXTRA_MSG) ?: intent?.getStringExtra("messageId")
    if (!msg.isNullOrEmpty()) map.putString("messageId", msg)
    intent?.removeExtra(EXTRA_CONV)
    intent?.removeExtra(EXTRA_MSG)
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
    val nm = reactContext.getSystemService(NotificationManager::class.java)
    nm.cancel(chatId, 0)
    val remaining = history.entries.firstOrNull { it.value.isNotEmpty() }
    if (remaining != null) {
      postConversation(
        reactContext,
        remaining.key,
        names[remaining.key] ?: "Someone",
        remaining.value,
        true
      )
    }
    postOrClearSummary(reactContext)
  }

  @ReactMethod
  fun cancelAll() {
    loadPersisted(reactContext)
    history.clear()
    names.clear()
    persist(reactContext)
    val nm = reactContext.getSystemService(NotificationManager::class.java)
    nm.cancelAll()
  }

  companion object {
    const val CHANNEL_ID = "messages_v2"
    const val EXTRA_CONV = "conversationId"
    const val EXTRA_NAME = "otherUsername"
    const val EXTRA_MSG = "messageId"
    private const val MAX_LINES = 20
    private const val PREFS = "chapp.localpush"
    private const val PREFS_KEY = "history"
    private const val AUTH_API = "apiUrl"
    private const val AUTH_TOKEN = "accessToken"
    private const val PREFETCH_KEY = "prefetchedMessages"
    private const val PREFETCH_MAX = 30
    private val prefetchLock = Any()
    private const val GROUP = "chapp.messages"
    private const val SUMMARY_TAG = "summary"
    private const val SUMMARY_ID = 91011

    data class Line(
      val id: String,
      val body: String,
      val time: Long,
      val fromMe: Boolean = false
    )

    private val history = HashMap<String, MutableList<Line>>()
    private val names = HashMap<String, String>()
    @Volatile
    private var historyLoaded = false
    @Volatile
    var pendingLaunchConv: String? = null
    @Volatile
    var pendingLaunchName: String? = null
    @Volatile
    var pendingLaunchMsg: String? = null
    @Volatile
    var appForeground = false

    fun stashLaunch(conversationId: String, otherUsername: String, messageId: String? = null) {
      pendingLaunchConv = conversationId
      pendingLaunchName = otherUsername
      pendingLaunchMsg = messageId?.takeIf { it.isNotBlank() }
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
      messageId: String?,
      fromMe: Boolean = false,
      silent: Boolean = false
    ) {
      val app = context.applicationContext
      val chatId = conversationId?.takeIf { it.isNotBlank() } ?: return
      loadPersisted(app)
      val name = displayName(otherUsername ?: title)
      val text = body.trim().ifEmpty { "New message" }
      val lineId = messageId?.takeIf { it.isNotBlank() } ?: "${System.currentTimeMillis()}"
      val lines = history.getOrPut(chatId) { mutableListOf() }
      if (lines.none { it.id == lineId }) {
        lines.add(Line(lineId, text, System.currentTimeMillis(), fromMe))
        while (lines.size > MAX_LINES) lines.removeAt(0)
      }
      names[chatId] = name
      persist(app)
      postConversation(app, chatId, name, lines, silent)
      restyleSiblings(app, chatId)
      postOrClearSummary(app)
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

    fun prefetchMessage(context: Context, messageId: String?) {
      val id = messageId?.trim().orEmpty()
      if (id.isEmpty()) return
      val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val api = prefs.getString(AUTH_API, "")?.trim().orEmpty().trimEnd('/')
      val token = prefs.getString(AUTH_TOKEN, "")?.trim().orEmpty()
      if (api.isEmpty() || token.isEmpty()) return
      thread(name = "chapp-prefetch") {
        var conn: HttpURLConnection? = null
        try {
          val encoded = URLEncoder.encode(id, "UTF-8")
          val url = URL("$api/messages/$encoded")
          conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "application/json")
            connectTimeout = 15000
            readTimeout = 15000
          }
          val code = conn.responseCode
          if (code !in 200..299) return@thread
          val body = conn.inputStream.bufferedReader().use { it.readText() }
          if (body.isNotBlank()) stashPrefetch(context, body)
        } catch (_: Exception) {
          // Opening the chat still falls back to pullMessage / loadMessages.
        } finally {
          conn?.disconnect()
        }
      }
    }

    fun stashPrefetch(context: Context, body: String) {
      val incoming = try {
        JSONObject(body)
      } catch (_: Exception) {
        return
      }
      val id = incoming.optString("id")
      if (id.isEmpty()) return
      synchronized(prefetchLock) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val arr = try {
          JSONArray(prefs.getString(PREFETCH_KEY, "[]") ?: "[]")
        } catch (_: Exception) {
          JSONArray()
        }
        for (i in 0 until arr.length()) {
          if (arr.optJSONObject(i)?.optString("id") == id) return
        }
        arr.put(incoming)
        while (arr.length() > PREFETCH_MAX) arr.remove(0)
        prefs.edit().putString(PREFETCH_KEY, arr.toString()).apply()
      }
    }

    fun takePrefetchJson(context: Context): String {
      synchronized(prefetchLock) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(PREFETCH_KEY, null)
        prefs.edit().remove(PREFETCH_KEY).apply()
        return if (raw.isNullOrBlank()) "[]" else raw
      }
    }

    private fun restyleSiblings(context: Context, exceptId: String) {
      val grouped = history.values.count { it.isNotEmpty() } > 1
      if (!grouped) return
      for ((id, lines) in history) {
        if (id == exceptId || lines.isEmpty()) continue
        postConversation(context, id, names[id] ?: "Someone", lines, true)
      }
    }

    private fun postConversation(
      context: Context,
      chatId: String,
      name: String,
      lines: List<Line>,
      silent: Boolean
    ) {
      if (lines.isEmpty()) return
      ensureChannel(context)
      val me = Person.Builder().setName("You").setKey("me").build()
      val them = Person.Builder().setName(name).setKey(chatId).build()
      val style = NotificationCompat.MessagingStyle(me)
      for (line in lines) {
        style.addMessage(
          NotificationCompat.MessagingStyle.Message(
            line.body,
            line.time,
            if (line.fromMe) me else them
          )
        )
      }
      val last = lines.last()
      val intent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        putExtra(EXTRA_CONV, chatId)
        putExtra(EXTRA_NAME, name)
        putExtra(EXTRA_MSG, last.id)
      }
      val pending = PendingIntent.getActivity(
        context,
        notifyId(chatId),
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val publicVersion = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle("chapp")
        .setContentText("New message")
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .build()
      val grouped = history.keys.count { history[it]?.isNotEmpty() == true } > 1
      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle(name)
        .setContentText(last.body)
        .setStyle(style)
        .setAutoCancel(true)
        .setNumber(lines.size)
        .setWhen(last.time)
        .setShowWhen(true)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(publicVersion)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setContentIntent(pending)
        .setOnlyAlertOnce(silent)
      if (silent) builder.setSilent(true) else builder.setDefaults(NotificationCompat.DEFAULT_ALL)
      if (grouped) {
        builder.setGroup(GROUP)
        builder.setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      }
      context.getSystemService(NotificationManager::class.java)
        .notify(chatId, 0, builder.build())
    }

    private fun postOrClearSummary(context: Context) {
      val nm = context.getSystemService(NotificationManager::class.java)
      val chats = history.entries.filter { it.value.isNotEmpty() }
      if (chats.size <= 1) {
        nm.cancel(SUMMARY_TAG, SUMMARY_ID)
        return
      }
      ensureChannel(context)
      val total = chats.sumOf { it.value.size }
      val title = "chapp · $total messages from…"
      val inbox = NotificationCompat.InboxStyle().setBigContentTitle(title)
      for ((id, lines) in chats.take(7)) {
        val n = names[id] ?: "Someone"
        inbox.addLine("$n  ${lines.last().body}")
      }
      val publicVersion = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle("chapp")
        .setContentText("New messages")
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .build()
      val launch = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pending = PendingIntent.getActivity(
        context,
        SUMMARY_ID,
        launch,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val summary = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle("chapp")
        .setContentText(title)
        .setStyle(inbox)
        .setGroup(GROUP)
        .setGroupSummary(true)
        .setAutoCancel(false)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(publicVersion)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setContentIntent(pending)
        .setSilent(true)
        .build()
      nm.notify(SUMMARY_TAG, SUMMARY_ID, summary)
    }

    private fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val nm = context.getSystemService(NotificationManager::class.java)
      try {
        nm.deleteNotificationChannel("messages")
      } catch (_: Exception) {
        // ignore
      }
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Messages",
        NotificationManager.IMPORTANCE_HIGH
      )
      channel.description = "Chat messages"
      channel.enableVibration(true)
      channel.setShowBadge(true)
      channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      nm.createNotificationChannel(channel)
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
            lines.add(
              Line(
                id,
                body,
                item.optLong("time", System.currentTimeMillis()),
                item.optBoolean("fromMe", false)
              )
            )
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
              .put("fromMe", line.fromMe)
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
