package com.example.ui.screens

import com.example.data.remote.AgentGiftGrantDto

/**
 * What the wallet hands the transfer sheet: the spendable balance, how much of it is free coins, and
 * the gifts the platform gave this account and it has not passed on yet.
 *
 * Its own file because a screen file with one public class in it has to be named after that class,
 * and this is not the sheet.
 */
data class AgentTransferWallet(
    val balanceCoins: Int,
    val freeCoinsRemaining: Int,
    val heldGifts: List<AgentGiftGrantDto>
)
