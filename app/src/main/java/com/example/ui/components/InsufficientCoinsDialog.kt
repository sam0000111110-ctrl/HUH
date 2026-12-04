package com.example.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Shown wherever the balance is short. The old flow stopped at a notice, so the user who had
 * just tried to spend had nowhere to go; this keeps the intent and puts the store one tap away.
 */
@Composable
fun InsufficientCoinsDialog(
    message: String,
    needed: Int,
    balance: Int,
    onDismiss: () -> Unit,
    onOpenStore: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("رصيدك مش كفاية", fontWeight = FontWeight.Bold) },
        text = {
            Column {
                Text(message, fontSize = 14.sp)
                if (needed > 0) {
                    Text(
                        "المطلوب: $needed نقطة · المتاح: $balance نقطة",
                        fontSize = 12.sp,
                        modifier = Modifier.padding(top = 6.dp)
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onOpenStore) { Text("اشحن النقاط") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("لاحقاً") }
        }
    )
}
