package com.chatapp

import android.content.Intent
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  override fun getMainComponentName(): String = "ChatApp"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    stashLaunchChat(intent)
  }

  override fun onResume() {
    super.onResume()
    LocalPushModule.appForeground = true
    stashLaunchChat(intent)
  }

  override fun onPause() {
    LocalPushModule.appForeground = false
    super.onPause()
  }

  private fun stashLaunchChat(intent: Intent?) {
    try {
      val incoming = intent ?: return
      val conv = incoming.getStringExtra(LocalPushModule.EXTRA_CONV)
        ?: incoming.getStringExtra("conversationId")
        ?: return
      if (conv.isEmpty()) return
      val name = incoming.getStringExtra(LocalPushModule.EXTRA_NAME)
        ?: incoming.getStringExtra("otherUsername")
        ?: "Someone"
      val messageId = incoming.getStringExtra(LocalPushModule.EXTRA_MSG)
        ?: incoming.getStringExtra("messageId")
      LocalPushModule.stashLaunch(conv, name, messageId)
      incoming.removeExtra(LocalPushModule.EXTRA_CONV)
      incoming.removeExtra(LocalPushModule.EXTRA_MSG)
    } catch (_: Exception) {
      // Never crash the activity over a notification extra.
    }
  }
}
