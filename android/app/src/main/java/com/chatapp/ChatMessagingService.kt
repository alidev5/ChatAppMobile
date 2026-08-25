package com.chatapp

import com.google.firebase.messaging.RemoteMessage
import io.invertase.firebase.messaging.ReactNativeFirebaseMessagingService

class ChatMessagingService : ReactNativeFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    val conversationId = data["conversationId"].orEmpty()
    val messageId = data["messageId"].orEmpty()
    val name = LocalPushModule.displayName(
      data["otherUsername"]
        ?: remoteMessage.notification?.title
        ?: "Someone"
    )
    val body = (data["body"] ?: remoteMessage.notification?.body ?: "New message").trim()
      .ifEmpty { "New message" }

    if (conversationId.isNotEmpty() && !LocalPushModule.appForeground) {
      LocalPushModule.showFromPush(this, name, body, conversationId, name, messageId)
    }
    if (messageId.isNotEmpty()) {
      LocalPushModule.ackDelivered(this, messageId)
      LocalPushModule.prefetchMessage(this, messageId)
    }
    super.onMessageReceived(remoteMessage)
  }
}
