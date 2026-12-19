package com.example.billing

import android.app.Activity
import android.content.Context
import android.util.Log
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.ConsumeParams
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryProductDetailsResult
import com.android.billingclient.api.QueryPurchasesParams
import com.example.R
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Manages Google Play Billing lifecycle (`BillingClient`) for consumable Coin Packs.
 * Never grants coins locally: always forwards `purchaseToken` to the backend
 * (`/api/billing/verify-play-purchase`) and calls `consumeAsync` only after server verification succeeds.
 */
class PlayBillingManager(
    context: Context,
    private val onVerifiedPurchaseReady: (productId: String, purchaseToken: String, orderId: String?) -> Unit,
    private val onBillingError: (String) -> Unit,
    /**
     * A subscription receipt, forwarded to the server exactly like a coin pack. Subscriptions are
     * acknowledged by the server and never consumed: consuming one would end it.
     */
    private val onVerifiedSubscriptionReady: (productId: String, purchaseToken: String, orderId: String?) -> Unit = { _, _, _ -> }
) : PurchasesUpdatedListener {

    companion object {
        private const val TAG = "PlayBillingManager"
        // The VIP plan. Its SKU has to exist in the Play Console before the server reports the
        // subscription enabled, so querying it while the feature is off is never attempted.
        val SUBSCRIPTION_PRODUCT_IDS = listOf(
            "huh_sub_monthly"
        )
        val COIN_PRODUCT_IDS = listOf(
            "ayer_coins_100",
            "ayer_coins_550",
            "ayer_coins_1200",
            "ayer_coins_3000",
            "ayer_coins_7500"
        )

        fun sha256Hex(input: String): String {
            val md = java.security.MessageDigest.getInstance("SHA-256")
            val digest = md.digest(input.toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }
    }

    // Kept so the error copy can come from resources; the client itself uses applicationContext.
    private val appContext: Context = context.applicationContext

    private val _isBillingReady = MutableStateFlow(false)
    val isBillingReady: StateFlow<Boolean> = _isBillingReady.asStateFlow()

    private val _formattedPrices = MutableStateFlow<Map<String, String>>(emptyMap())
    val formattedPrices: StateFlow<Map<String, String>> = _formattedPrices.asStateFlow()

    private val productDetailsById = mutableMapOf<String, ProductDetails>()
    private val subscriptionDetailsById = mutableMapOf<String, ProductDetails>()

    private val _subscriptionPrices = MutableStateFlow<Map<String, String>>(emptyMap())
    val subscriptionPrices: StateFlow<Map<String, String>> = _subscriptionPrices.asStateFlow()

    /** Set from the server's price list: off until the Play Console subscription exists. */
    private var subscriptionsEnabled = false

    private val billingClient: BillingClient? = try {
        BillingClient.newBuilder(context.applicationContext)
            .setListener(this)
            .enablePendingPurchases(
                PendingPurchasesParams.newBuilder()
                    .enableOneTimeProducts()
                    .build()
            )
            .build()
    } catch (t: Throwable) {
        Log.w(TAG, "BillingClient unavailable in this environment", t)
        null
    }

    fun startConnection() {
        val client = billingClient ?: return
        if (client.isReady) {
            queryProductCatalog()
            queryUnconsumedPurchases()
            querySubscriptionsIfEnabled()
            return
        }
        try {
            client.startConnection(object : BillingClientStateListener {
                override fun onBillingSetupFinished(billingResult: BillingResult) {
                    if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
                        _isBillingReady.value = true
                        queryProductCatalog()
                        queryUnconsumedPurchases()
                        querySubscriptionsIfEnabled()
                    } else {
                        _isBillingReady.value = false
                        Log.w(TAG, "Play Billing setup failed: ${billingResult.debugMessage}")
                    }
                }

                override fun onBillingServiceDisconnected() {
                    _isBillingReady.value = false
                }
            })
        } catch (t: Throwable) {
            Log.w(TAG, "Failed to start Play Billing connection", t)
            _isBillingReady.value = false
        }
    }

    fun queryProductCatalog() {
        val client = billingClient ?: return
        if (!client.isReady) return
        val productList = COIN_PRODUCT_IDS.map { productId ->
            QueryProductDetailsParams.Product.newBuilder()
                .setProductId(productId)
                .setProductType(BillingClient.ProductType.INAPP)
                .build()
        }
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(productList)
            .build()

        client.queryProductDetailsAsync(params) { result, productDetailsResult ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                val priceMap = mutableMapOf<String, String>()
                // Billing 8.0.0 hands back the products it fetched and, separately, the ones it
                // could not, each with its own status. Before 8.0.0 an unfetched product was
                // simply absent, so a missing price and a broken product looked the same.
                productDetailsResult.productDetailsList.forEach { details ->
                    productDetailsById[details.productId] = details
                    details.oneTimePurchaseOfferDetails?.formattedPrice?.let { price ->
                        priceMap[details.productId] = price
                    }
                }
                logUnfetchedProducts("in-app", productDetailsResult)
                _formattedPrices.value = priceMap
            }
        }
    }

    /**
     * Logs the products Play could not fetch. It is a log, not a user-facing error: the catalogue
     * is what the store shows, and a product that is not configured or not offered to this account
     * is a store-side problem the app cannot fix. It has to be visible somewhere, because an empty
     * price is otherwise indistinguishable from a product the user cannot buy.
     */
    private fun logUnfetchedProducts(kind: String, productDetailsResult: QueryProductDetailsResult) {
        val unfetched = productDetailsResult.unfetchedProductList
        if (unfetched.isEmpty()) return
        Log.w(
            TAG,
            "Play Billing could not fetch ${unfetched.size} $kind product(s): " +
                unfetched.joinToString { "${it.productId}=${it.statusCode}" }
        )
    }

    fun queryUnconsumedPurchases() {
        val client = billingClient ?: return
        if (!client.isReady) return
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP)
            .build()
        client.queryPurchasesAsync(params) { result, purchases ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                purchases.forEach { handlePurchase(it) }
            }
        }
    }

    /**
     * What Play charges for this coin pack right now, in micros, or null when Play has not published
     * a price for it yet.
     *
     * Product analytics reports the price the sheet is about to show, and the app has no price of its
     * own to report: the amount a buyer pays is Play's, and the coins it buys are the server's
     * (docs/PURCHASABLES.md).
     */
    fun priceMicrosOf(productId: String): Long? =
        productDetailsById[productId]?.oneTimePurchaseOfferDetails?.priceAmountMicros

    /** The ISO 4217 code Play publishes with that price, or null when it has published none. */
    fun priceCurrencyOf(productId: String): String? =
        productDetailsById[productId]?.oneTimePurchaseOfferDetails?.priceCurrencyCode

    fun launchPurchaseFlow(activity: Activity?, productId: String, userUid: String? = null) {
        val client = billingClient
        if (client == null || !client.isReady || activity == null) {
            onBillingError(appContext.getString(R.string.err_play_store_unavailable_coins))
            return
        }
        val details = productDetailsById[productId]
        if (details == null) {
            queryProductCatalog()
            onBillingError(appContext.getString(R.string.err_play_price_loading, productId))
            return
        }

        val productParams = BillingFlowParams.ProductDetailsParams.newBuilder()
            .setProductDetails(details)
            .build()
        val flowParamsBuilder = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(listOf(productParams))

        if (!userUid.isNullOrBlank()) {
            flowParamsBuilder.setObfuscatedAccountId(sha256Hex(userUid))
        }

        val flowParams = flowParamsBuilder.build()

        val result = client.launchBillingFlow(activity, flowParams)
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            onBillingError(appContext.getString(R.string.err_play_payment_sheet_failed, result.debugMessage))
        }
    }

    override fun onPurchasesUpdated(billingResult: BillingResult, purchases: MutableList<Purchase>?) {
        when (billingResult.responseCode) {
            BillingClient.BillingResponseCode.OK -> {
                purchases?.forEach { handlePurchase(it) }
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> {
                onBillingError(appContext.getString(R.string.err_play_purchase_cancelled))
            }
            else -> {
                onBillingError(appContext.getString(R.string.err_play_payment_failed, billingResult.debugMessage))
            }
        }
    }


    /** Called once the server's price list says the subscription is on sale. */
    fun setSubscriptionsEnabled(enabled: Boolean) {
        if (subscriptionsEnabled == enabled) return
        subscriptionsEnabled = enabled
        querySubscriptionsIfEnabled()
    }

    private fun querySubscriptionsIfEnabled() {
        if (!subscriptionsEnabled) return
        querySubscriptionProducts()
        queryActiveSubscriptions()
    }

    fun querySubscriptionProducts() {
        val client = billingClient ?: return
        if (!client.isReady) return
        val productList = SUBSCRIPTION_PRODUCT_IDS.map { productId ->
            QueryProductDetailsParams.Product.newBuilder()
                .setProductId(productId)
                .setProductType(BillingClient.ProductType.SUBS)
                .build()
        }
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(productList)
            .build()
        client.queryProductDetailsAsync(params) { result, productDetailsResult ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                val priceMap = mutableMapOf<String, String>()
                productDetailsResult.productDetailsList.forEach { details ->
                    subscriptionDetailsById[details.productId] = details
                    val offer = details.subscriptionOfferDetails?.firstOrNull()
                    val price = offer?.pricingPhases?.pricingPhaseList?.firstOrNull()?.formattedPrice
                    if (price != null) priceMap[details.productId] = price
                }
                logUnfetchedProducts("subscription", productDetailsResult)
                _subscriptionPrices.value = priceMap
            }
        }
    }

    /** The active subscriptions Play knows about; the server decides what they are worth. */
    fun queryActiveSubscriptions() {
        val client = billingClient ?: return
        if (!client.isReady || !subscriptionsEnabled) return
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.SUBS)
            .build()
        client.queryPurchasesAsync(params) { result, purchases ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                purchases.forEach { purchase ->
                    if (purchase.purchaseState == Purchase.PurchaseState.PURCHASED) {
                        val productId = purchase.products.firstOrNull().orEmpty()
                        if (productId.isNotBlank() && purchase.purchaseToken.isNotBlank()) {
                            onVerifiedSubscriptionReady(productId, purchase.purchaseToken, purchase.orderId)
                        }
                    }
                }
            }
        }
    }

    fun launchSubscriptionFlow(activity: Activity?, productId: String, userUid: String? = null) {
        val client = billingClient
        if (client == null || !client.isReady || activity == null) {
            onBillingError(appContext.getString(R.string.err_play_store_unavailable_subscription))
            return
        }
        if (!subscriptionsEnabled) {
            onBillingError(appContext.getString(R.string.err_subscription_unavailable))
            return
        }
        val details = subscriptionDetailsById[productId]
        if (details == null) {
            querySubscriptionProducts()
            onBillingError(appContext.getString(R.string.err_subscription_loading))
            return
        }
        val offerToken = details.subscriptionOfferDetails?.firstOrNull()?.offerToken
        if (offerToken.isNullOrBlank()) {
            onBillingError(appContext.getString(R.string.err_subscription_no_plan))
            return
        }
        val productParams = BillingFlowParams.ProductDetailsParams.newBuilder()
            .setProductDetails(details)
            .setOfferToken(offerToken)
            .build()
        val flowParamsBuilder = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(listOf(productParams))
        if (!userUid.isNullOrBlank()) {
            flowParamsBuilder.setObfuscatedAccountId(sha256Hex(userUid))
        }
        val result = client.launchBillingFlow(activity, flowParamsBuilder.build())
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            onBillingError(appContext.getString(R.string.err_subscription_sheet_failed, result.debugMessage))
        }
    }

    private fun handlePurchase(purchase: Purchase) {
        when (purchase.purchaseState) {
            Purchase.PurchaseState.PURCHASED -> {
                val productId = purchase.products.firstOrNull().orEmpty()
                if (productId.isNotBlank() && purchase.purchaseToken.isNotBlank()) {
                    onVerifiedPurchaseReady(productId, purchase.purchaseToken, purchase.orderId)
                }
            }
            Purchase.PurchaseState.PENDING -> {
                onBillingError(appContext.getString(R.string.err_play_payment_pending))
            }
            else -> Unit
        }
    }

    fun consumeVerifiedPurchase(purchaseToken: String) {
        val client = billingClient ?: return
        if (!client.isReady || purchaseToken.isBlank()) return
        val consumeParams = ConsumeParams.newBuilder()
            .setPurchaseToken(purchaseToken)
            .build()
        client.consumeAsync(consumeParams) { result, _ ->
            if (result.responseCode != BillingClient.BillingResponseCode.OK) {
                Log.w(TAG, "consumeAsync returned code=${result.responseCode}: ${result.debugMessage}")
            }
        }
    }

    fun endConnection() {
        runCatching { billingClient?.endConnection() }
    }
}
