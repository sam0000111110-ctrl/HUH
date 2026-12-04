package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerSurfaceElevated
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Profile boost: 24 hours at the top of the match queue. It is a paid product, so the card
 * always shows the server price and, once bought, the exact time it runs out.
 */
@Composable
fun ProfileBoostCard(
    boostedUntilMs: Long,
    priceCoins: Int,
    onBuy: () -> Unit,
    modifier: Modifier = Modifier,
    nowMs: Long = System.currentTimeMillis()
) {
    val active = boostedUntilMs > nowMs
    Card(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.25f))
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(
                text = "تعزيز الظهور 🚀",
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White
            )
            Spacer(modifier = Modifier.height(4.dp))
            if (active) {
                val formatted = SimpleDateFormat("dd/MM HH:mm", Locale.getDefault())
                    .format(Date(boostedUntilMs))
                Text(
                    text = "حسابك معزّز حتى $formatted — بيظهر قبل غيره في المطابقة.",
                    fontSize = 12.sp,
                    color = AyerGold
                )
            } else {
                Text(
                    text = "ظهور أول في المطابقة لمدة 24 ساعة مقابل $priceCoins نقطة.",
                    fontSize = 12.sp,
                    color = Color.White.copy(alpha = 0.75f)
                )
                Spacer(modifier = Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Button(
                        onClick = onBuy,
                        colors = ButtonDefaults.buttonColors(containerColor = AyerGold)
                    ) {
                        Text(
                            text = "فعّل التعزيز ($priceCoins 🪙)",
                            color = Color.Black,
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp
                        )
                    }
                }
            }
        }
    }
}
