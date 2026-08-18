package com.chatapp

import android.content.Intent
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.bridge.Arguments
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.facebook.react.modules.core.DeviceEventManagerModule

class MainActivity : ReactActivity() {

  override fun getMainComponentName(): String = "ChatApp"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    emitOpenChat(intent)
  }

  override fun onResume() {
    super.onResume()
    emitOpenChat(intent)
  }

  private fun emitOpenChat(intent: Intent?) {
    val conv = intent?.getStringExtra(LocalPushModule.EXTRA_CONV)
      ?: intent?.getStringExtra("conversationId")
      ?: return
    if (conv.isEmpty()) return
    val name = intent.getStringExtra(LocalPushModule.EXTRA_NAME)
      ?: intent.getStringExtra("otherUsername")
      ?: "Chat"
    LocalPushModule.stashLaunch(conv, name)
    val ctx = reactHost?.currentReactContext ?: return
    val payload = Arguments.createMap().apply {
      putString("conversationId", conv)
      putString("otherUsername", name)
    }
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("openChatFromNotification", payload)
    intent.removeExtra(LocalPushModule.EXTRA_CONV)
  }
}
