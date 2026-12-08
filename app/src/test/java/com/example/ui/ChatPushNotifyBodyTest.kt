package com.example.ui

import com.example.data.repository.AyerRepository.Companion.chatPushNotifyBody
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The push request has to name the stored message. Without that id the server refuses the request,
 * and the notify call is best-effort, so the failure is a silent loss of every notification.
 */
class ChatPushNotifyBodyTest {

    @Test
    fun `the notify body carries the stored message id`() {
        val body = chatPushNotifyBody(
            senderUid = "uid_a",
            friendUid = "uid_b",
            messageId = "msg_123",
            text = "hello"
        )
        assertEquals("msg_123", body.messageId)
    }

    @Test
    fun `the chat id is the sorted pair, as the server derives it`() {
        val body = chatPushNotifyBody(
            senderUid = "uid_z",
            friendUid = "uid_a",
            messageId = "msg_123",
            text = null
        )
        assertEquals("uid_a_uid_z", body.chatId)
        assertEquals("uid_a", body.recipientUid)
    }
}
