package com.example.data.remote

import com.example.calls.CallReliabilityConfigDto
import com.example.util.noticeRevokedSessions
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import org.json.JSONObject
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query
import java.util.concurrent.TimeUnit

interface BackendPlatformApi {
    @GET("api/config/flags")
    suspend fun getFeatureFlags(): Response<FeatureFlagsDto>

    @GET("api/config/call-reliability")
    suspend fun getCallReliabilityConfig(): Response<CallReliabilityConfigDto>

    /**
     * Copy overrides for [lang]. Sending the ETag of the table already on the device turns
     * an unchanged table into a 304 with no body.
     */
    @GET("api/config/copy")
    suspend fun getAppCopy(
        @Query("lang") lang: String,
        @Header("If-None-Match") etag: String? = null
    ): Response<AppCopyResponseDto>

    /**
     * Tells the server this session is ending.
     *
     * With `AUTH_REVOKE_ON_LOGOUT` off the server answers `{ok: true, revocationEnabled: false}` and
     * writes nothing, so this call is inert until the flag is turned on; with it on, the account's
     * tokens minted before this moment stop being accepted. The answer is not read for authority
     * here - the sign-out does not wait on it.
     */
    @POST("api/auth/logout")
    suspend fun postSignOutRevocation(
        @Header("Authorization") bearerToken: String
    ): Response<SignOutRevocationDto>

    @POST("api/auth/sync")
    suspend fun syncAuth(
        @Header("Authorization") bearerToken: String,
        @Body body: AuthSyncRequestDto
    ): Response<WalletSummaryResponseDto>

    /**
     * Passing coins to another account. Agents only: the server refuses every other account with
     * AGENT_ONLY, and there is no price on this call - it is not a purchase.
     */
    @POST("api/agent/transfer")
    suspend fun transferAgentCoins(
        @Header("Authorization") bearerToken: String,
        @Header("Idempotency-Key") idempotencyKey: String,
        @Body body: AgentTransferRequestDto
    ): Response<AgentTransferResponseDto>

    /** Passing on a gift the platform gave this account. Same account rule as the coins above. */
    @POST("api/agent/gift-transfer")
    suspend fun transferAgentGift(
        @Header("Authorization") bearerToken: String,
        @Header("Idempotency-Key") idempotencyKey: String,
        @Body body: AgentGiftTransferRequestDto
    ): Response<AgentGiftTransferResponseDto>

    @GET("api/wallet/summary")
    suspend fun getWalletSummary(
        @Header("Authorization") bearerToken: String,
        @Query("limit") limit: Int = 50
    ): Response<WalletSummaryResponseDto>

    @POST("api/wallet/daily-bonus")
    suspend fun claimDailyBonus(
        @Header("Authorization") bearerToken: String,
        // Non-nullable with no default on purpose: the server's free-coin device cap is skipped
        // when this header is missing, so a call site that forgets it must not compile.
        @Header("X-Device-Id") deviceId: String
    ): Response<DailyBonusResponseDto>

    @POST("api/wallet/mission-reward")
    suspend fun claimMissionReward(
        @Header("Authorization") bearerToken: String,
        @Body body: MissionRewardRequestDto,
        // See claimDailyBonus: the cap is skipped without this header.
        @Header("X-Device-Id") deviceId: String
    ): Response<MissionRewardResponseDto>

    @POST("api/host/apply")
    suspend fun applyForHost(
        @Header("Authorization") bearerToken: String,
        @Body body: ApplyHostRequestDto
    ): Response<ApplyHostResponseDto>

    @POST("api/agency/sub-agents/{uid}/rate")
suspend fun setSubAgentCommission(
    @Header("Authorization") bearerToken: String,
    @Path("uid") uid: String,
    @Body body: SetSubAgentCommissionRequestDto
): Response<SetSubAgentCommissionResponseDto>

@GET("api/gifts")
    suspend fun getGiftCatalog(): Response<GiftCatalogResponseDto>

    @GET("api/ranks/me")
    suspend fun getMyRank(@Header("Authorization") bearerToken: String): Response<MyRankResponseDto>

    /** The creator leaderboard, plus this account's own position when it is off the page. */
    @GET("api/ranks/leaderboard")
    suspend fun getCreatorLeaderboard(
        @Header("Authorization") bearerToken: String,
        @Query("limit") limit: Int
    ): Response<CreatorLeaderboardResponseDto>

    /** The prices the server will charge, for the UI to display. Public, no auth needed. */
    @GET("api/pricing")
    suspend fun getPricing(): Response<PricingDto>

    /**
     * The same public payload, read before sign-in for `minSupportedVersionCode` alone. The floor
     * has to be known while the login screen is up, which is before any repository exists.
     */
    @GET("api/pricing")
    suspend fun getLaunchPricing(): Response<LaunchPricingDto>

    /** Profile boost: the server price and when the current one runs out. */
    @GET("api/boost/status")
    suspend fun getBoostStatus(
        @Header("Authorization") bearerToken: String
    ): Response<BoostStatusDto>

    /**
     * Buy a 24-hour profile boost. The server prices it; `amount` is only a claim it verifies,
     * so a modified client cannot buy attention for one coin.
     */
    @POST("api/wallet/spend")
    suspend fun buyProfileBoost(
        @Header("Authorization") bearerToken: String,
        @Body body: BoostPurchaseRequestDto
    ): Response<BoostPurchaseResponseDto>

    /** The public gift feed: what makes a gift visible to everyone, not only to the two people. */
    @GET("api/gifts/feed")
    suspend fun getGiftFeed(@Query("limit") limit: Int = 20): Response<GiftFeedResponseDto>

    /** A public profile: display name, rank and received gifts. No balance, no contact data. */
    @GET("api/users/{uid}/public")
    suspend fun getPublicProfile(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String
    ): Response<PublicProfileResponseDto>

    @POST("api/wallet/gift")
    suspend fun sendGift(
        @Header("Authorization") bearerToken: String,
        @Body body: SendGiftRequestDto
    ): Response<SendGiftResponseDto>

    @POST("api/paid-media/unlock")
    suspend fun unlockPaidMedia(
        @Header("Authorization") bearerToken: String,
        @Body body: UnlockPaidMediaRequestDto
    ): Response<WalletSummaryResponseDto>

    /**
     * A buyer asking for their coins back on a paid image or video. The server decides: a failed
     * delivery is refunded at once, anything else waits for a reviewer, and a refusal comes back
     * as 409 carrying the sentence the buyer should read. The client never decides eligibility.
     */
    @POST("api/paid-media/refund")
    suspend fun requestPaidMediaRefund(
        @Header("Authorization") bearerToken: String,
        @Body body: PaidMediaRefundRequestDto
    ): Response<PaidMediaRefundResponseDto>

    /**
     * The caller's own paid-media purchases, so the refund action on a message can be rebuilt after
     * the app restarts. Read only: it answers what a refund would pay, and the refund itself is
     * still the POST above with the server's own decision behind it.
     */
    @GET("api/paid-media/recovery")
    suspend fun getPaidMediaRecovery(
        @Header("Authorization") bearerToken: String
    ): Response<PaidMediaRecoveryResponseDto>

    @POST("api/billing/verify-play-subscription")
    suspend fun verifyPlaySubscription(
        @Header("Authorization") bearerToken: String,
        @Body body: VerifyPlaySubscriptionRequestDto
    ): Response<VerifyPlaySubscriptionResponseDto>

    @POST("api/billing/verify-play-purchase")
    suspend fun verifyPlayPurchase(
        @Header("Authorization") bearerToken: String,
        @Body body: VerifyPlayPurchaseRequestDto
    ): Response<VerifyPlayPurchaseResponseDto>

    @POST("api/push/chat-notify")
    suspend fun notifyChatMessage(
        @Header("Authorization") bearerToken: String,
        @Body body: ChatPushNotifyRequestDto
    ): Response<Unit>

    @POST("api/age-verification/submit")
    suspend fun submitAgeVerification(
        @Header("Authorization") bearerToken: String,
        @Body body: SubmitAgeVerificationRequestDto,
        @Header("X-Device-Id") deviceId: String? = null
    ): Response<SubmitAgeVerificationResponseDto>

    @GET("api/agency/dashboard")
    suspend fun getAgencyDashboard(
        @Header("Authorization") bearerToken: String
    ): Response<AgencyDashboardResponseDto>

    @POST("api/agency/invites")
    suspend fun createAgencyInvite(
        @Header("Authorization") bearerToken: String,
        @Body body: CreateAgencyInviteRequestDto
    ): Response<CreateAgencyInviteResponseDto>

    @GET("api/agency/invites")
    suspend fun getAgencyInvites(
        @Header("Authorization") bearerToken: String
    ): Response<AgencyInviteListDto>

    /** The offers addressed to this account's verified contact, which is the invitee's own list. */
    @GET("api/agency/invites/mine")
    suspend fun getMyAgencyInvites(
        @Header("Authorization") bearerToken: String
    ): Response<AgencyInviteListDto>

    @POST("api/agency/invites/{id}/accept")
    suspend fun acceptAgencyInvite(
        @Header("Authorization") bearerToken: String,
        @Path("id") id: String
    ): Response<AcceptAgencyInviteResponseDto>

    @POST("api/agency/invites/{id}/decline")
    suspend fun declineAgencyInvite(
        @Header("Authorization") bearerToken: String,
        @Path("id") id: String
    ): Response<AgencyInviteEnvelopeDto>

    @POST("api/agency/invites/{id}/cancel")
    suspend fun cancelAgencyInvite(
        @Header("Authorization") bearerToken: String,
        @Path("id") id: String
    ): Response<AgencyInviteEnvelopeDto>

    @POST("api/payouts/request")
    suspend fun createPayoutRequest(
        @Header("Authorization") bearerToken: String,
        @Body body: CreatePayoutRequestDto
    ): Response<CreatePayoutResponseDto>

    // The host's own way out of a request that has not been paid. It answers the same envelope as a
    // request: the cancelled row and the wallet it moved. A request that is already decided comes
    // back 409 PAYOUT_ALREADY_FINALIZED, and one that is not the caller's comes back 404 on purpose.
    @POST("api/payouts/cancel")
    suspend fun cancelPayoutRequest(
        @Header("Authorization") bearerToken: String,
        @Body body: CancelPayoutRequestDto
    ): Response<CreatePayoutResponseDto>

    @GET("api/payouts")
    suspend fun getMyPayouts(
        @Header("Authorization") bearerToken: String
    ): Response<PayoutListResponseDto>

    @POST("api/reports")
    suspend fun createReport(
        @Header("Authorization") bearerToken: String,
        @Body body: CreateReportRequestDto
    ): Response<Unit>

    @GET("api/blocks")
    suspend fun getBlocks(
        @Header("Authorization") bearerToken: String
    ): Response<BlockedUsersResponseDto>

    @POST("api/blocks")
    suspend fun blockUser(
        @Header("Authorization") bearerToken: String,
        @Body body: BlockUserRequestDto
    ): Response<BlockedUsersResponseDto>

    @DELETE("api/blocks/{blockedUid}")
    suspend fun unblockUser(
        @Header("Authorization") bearerToken: String,
        @Path("blockedUid") blockedUid: String
    ): Response<BlockedUsersResponseDto>

    @DELETE("api/account")
    suspend fun deleteAccount(
        @Header("Authorization") bearerToken: String
    ): Response<DeleteAccountResponseDto>

    // Matchmaking & LiveKit Broadcasts
    @POST("api/match/join")
    suspend fun joinMatchQueue(
        @Header("Authorization") bearerToken: String,
        @Body body: JoinMatchRequestDto
    ): Response<MatchJoinPollResponseDto>

    @GET("api/match/poll")
    suspend fun pollMatchQueue(
        @Header("Authorization") bearerToken: String
    ): Response<MatchJoinPollResponseDto>

    @POST("api/match/leave")
    suspend fun leaveMatchQueue(
        @Header("Authorization") bearerToken: String,
        @Body body: LeaveMatchRequestDto
    ): Response<Unit>

    @GET("api/streams")
    suspend fun listLiveStreams(
        @Header("Authorization") bearerToken: String,
        @Query("category") category: String? = null
    ): Response<LiveStreamsListResponseDto>

    @POST("api/streams")
    suspend fun startLiveStream(
        @Header("Authorization") bearerToken: String,
        @Body body: StartStreamRequestDto
    ): Response<StreamSessionResponseDto>

    @POST("api/streams/{id}/join")
    suspend fun joinLiveStream(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String
    ): Response<StreamSessionResponseDto>

    @POST("api/streams/{id}/leave")
    suspend fun leaveLiveStream(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String
    ): Response<Unit>

    @POST("api/streams/{id}/end")
    suspend fun endLiveStream(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String
    ): Response<Unit>

    @POST("api/moderation/samples")
    suspend fun submitModerationSample(
        @Header("Authorization") bearerToken: String,
        @Body body: SubmitModerationSampleRequestDto
    ): Response<SubmitModerationSampleResponseDto>

    @POST("api/streams/{id}/emergency-stop")
    suspend fun emergencyStopStream(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String,
        @Body body: EmergencyStopStreamRequestDto
    ): Response<EmergencyStopStreamResponseDto>

    @POST("api/streams/{id}/block")
    suspend fun setStreamViewerBlocked(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String,
        @Body body: StreamViewerBlockRequestDto
    ): Response<StreamViewerBlockResponseDto>

    // Admin Endpoints
    @GET("api/admin/age-verifications")
    suspend fun listAdminAgeVerifications(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String = "PENDING_REVIEW"
    ): Response<AdminAgeVerificationsResponseDto>

    @POST("api/admin/age-verifications/{uid}/review")
    suspend fun reviewAdminAgeVerification(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: ReviewAgeRequestDto
    ): Response<ReviewAgeResponseDto>


    /** Live hosts, most-watched first as the server sorts them. Behind ADMIN_LIVE_HOST_PICKER_ENABLED. */
    @GET("api/admin/live-hosts")
    suspend fun listAdminLiveHosts(
        @Header("Authorization") bearerToken: String,
        @Query("limit") limit: Int = 50
    ): Response<AdminLiveHostsResponseDto>

    @GET("api/admin/payouts")
    suspend fun listAdminPayouts(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String? = null
    ): Response<PayoutListResponseDto>

    @POST("api/admin/payouts/{requestId}/review")
    suspend fun reviewAdminPayout(
        @Header("Authorization") bearerToken: String,
        @Path("requestId") requestId: String,
        @Body body: ReviewPayoutRequestDto
    ): Response<CreatePayoutResponseDto>

    @POST("api/admin/users/{uid}/roles")
    suspend fun updateUserRolesAdmin(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: AdminUpdateRolesRequestDto
    ): Response<AdminUpdateRolesResponseDto>

    @POST("api/admin/users/{uid}/status")
    suspend fun updateUserStatusAdmin(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: UpdateUserStatusRequestDto
    ): Response<UpdateUserStatusResponseDto>

    @GET("api/admin/host-applications")
    suspend fun listAdminHostApplications(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String = "PENDING"
    ): Response<HostApplicationsListResponseDto>

    @POST("api/admin/host-applications/{uid}/review")
    suspend fun reviewAdminHostApplication(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: ReviewHostApplicationRequestDto
    ): Response<ApplyHostResponseDto>

    @GET("api/admin/audit-logs")
    suspend fun listAdminAuditLogs(
        @Header("Authorization") bearerToken: String,
        @Query("limit") limit: Int = 100
    ): Response<AuditLogsListResponseDto>

    /**
     * H48: who an account is, before an operator suspends or bans it. USER_STATUS only on the
     * server; 404 means there is no such account.
     */
    @GET("api/admin/users/{uid}")
    suspend fun getAdminUser(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String
    ): Response<AdminUserSummaryDto>

    @GET("api/admin/economy/config")
    suspend fun getEconomyConfigAdmin(
        @Header("Authorization") bearerToken: String
    ): Response<EconomyConfigDto>

    @PUT("api/admin/economy/config")
    suspend fun updateEconomyConfigAdmin(
        @Header("Authorization") bearerToken: String,
        @Body body: UpdateEconomyConfigRequestDto
    ): Response<EconomyConfigDto>

    @GET("api/admin/reports")
    suspend fun listAdminReports(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String = "PENDING_REVIEW"
    ): Response<ModerationReportsListResponseDto>

    @POST("api/admin/reports/{reportId}/resolve")
    suspend fun resolveAdminReport(
        @Header("Authorization") bearerToken: String,
        @Path("reportId") reportId: String,
        @Body body: ResolveReportRequestDto
    ): Response<Unit>

    @GET("api/badges/config")
    suspend fun getBadgeConfig(
        @Header("Authorization") bearerToken: String
    ): Response<BadgeLevelsResponseDto>

    @GET("api/badges/me")
    suspend fun getMyBadgeStatus(
        @Header("Authorization") bearerToken: String
    ): Response<MyBadgeStatusDto>

    @GET("api/admin/badges/levels")
    suspend fun getBadgeLevelsAdmin(
        @Header("Authorization") bearerToken: String
    ): Response<BadgeLevelsResponseDto>

    @PUT("api/admin/badges/levels")
    suspend fun updateBadgeLevelsAdmin(
        @Header("Authorization") bearerToken: String,
        @Body body: UpdateBadgeLevelsRequestDto
    ): Response<BadgeLevelsResponseDto>

    @GET("api/admin/gifts")
    suspend fun getGiftCatalogAdmin(
        @Header("Authorization") bearerToken: String
    ): Response<AdminGiftCatalogDto>

    @PUT("api/admin/gifts")
    suspend fun updateGiftCatalogAdmin(
        @Header("Authorization") bearerToken: String,
        @Body body: AdminGiftCatalogDto
    ): Response<AdminGiftCatalogDto>

    @GET("api/admin/badges/users")
    suspend fun listAdminBadgeUsers(
        @Header("Authorization") bearerToken: String,
        @Query("phoneOnly") phoneOnly: Boolean = true
    ): Response<BadgeUsersResponseDto>

    @GET("api/admin/moderation/samples")
    suspend fun listAdminModerationSamples(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String = "QUEUE"
    ): Response<ModerationSamplesListResponseDto>

    @POST("api/admin/moderation/samples/{sampleId}/review")
    suspend fun reviewAdminModerationSample(
        @Header("Authorization") bearerToken: String,
        @Path("sampleId") sampleId: String,
        @Body body: ReviewModerationSampleRequestDto
    ): Response<ReviewModerationSampleResponseDto>

    companion object {
        /**
         * The minimum version code the server publishes, or null when it publishes none or the call
         * cannot be made. Null means no gate: the client never invents a floor, and a failed fetch
         * must not lock a user out of a build that may be perfectly current.
         */
        suspend fun publishedMinSupportedVersionCodeAtLaunch(): Int? {
            val url = com.example.BuildConfig.CALL_BACKEND_URL.trim()
            val isAllowedScheme = url.startsWith("https://") ||
                (com.example.BuildConfig.DEBUG && url.startsWith("http://"))
            if (!isAllowedScheme) return null
            val api = runCatching { create(url) }.getOrNull() ?: return null
            val res = runCatching { api.getLaunchPricing() }.getOrNull() ?: return null
            if (!res.isSuccessful) return null
            return res.body()?.minSupportedVersionCode?.takeIf { it > 0 }
        }

        fun create(baseUrl: String): BackendPlatformApi {
            val normalized = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
            val client = clientFor()

            return Retrofit.Builder()
                .baseUrl(normalized)
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create())
                .build()
                .create(BackendPlatformApi::class.java)
        }

        /**
         * The one client every platform call goes through, built in one place so its settings can be
         * asserted instead of inherited. Same shape as the other four backend clients
         * (`FriendsApi.clientFor`, `CallBackApi.clientFor`, the two stream clients): the attestation
         * interceptor is a parameter so a unit test can drive this exact chain without a Play
         * Integrity verdict.
         */
        internal fun clientFor(
            appCheck: Interceptor = com.example.util.AppCheckInterceptor()
        ): OkHttpClient {
            val logger = HttpLoggingInterceptor().apply {
                // Request URLs carry stream ids, chat ids and admin paths; keep them
                // out of release logcat entirely and log only in debug builds.
                level = if (com.example.BuildConfig.DEBUG) {
                    HttpLoggingInterceptor.Level.BASIC
                } else {
                    HttpLoggingInterceptor.Level.NONE
                }
                redactHeader("Authorization")
            }
            return OkHttpClient.Builder()
                .connectTimeout(12, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .addInterceptor(appCheck)
                .addInterceptor(logger)
                // One line, the same one the other four backend clients carry: a refusal on any of
                // them reaches the same guard.
                .noticeRevokedSessions()
                // Never resend a request on its own. OkHttp's default is true, which re-sends a POST
                // whose connection dropped, so this line is what keeps the client from creating a
                // second attempt at all - defence in depth on every route this client carries,
                // whether or not that route has an idempotency key (H178). It is a premise, so
                // BackendPlatformApiClientTest fails if it is removed or flipped to true, and that
                // test asserts the built client rather than the text of this comment.
                .retryOnConnectionFailure(false)
                .build()
        }

        fun extractErrorInfo(response: Response<*>, fallback: String): Pair<String, String> {
            return try {
                val raw = response.errorBody()?.string().orEmpty()
                if (raw.isBlank()) return "" to fallback
                val json = JSONObject(raw)
                val code = json.optString("error").orEmpty()
                val msg = json.optString("message").takeIf { it.isNotBlank() } ?: fallback
                code to msg
            } catch (_: Throwable) {
                "" to fallback
            }
        }

        fun extractErrorMessage(response: Response<*>, fallback: String): String {
            return extractErrorInfo(response, fallback).second
        }

        /**
         * The same lookup with a lazy fallback, so a caller can resolve the fallback text from
         * resources only when the server did not send a message of its own.
         */
        fun extractErrorInfo(response: Response<*>, fallback: () -> String): Pair<String, String> {
            return try {
                val raw = response.errorBody()?.string().orEmpty()
                if (raw.isBlank()) return "" to fallback()
                val json = JSONObject(raw)
                val code = json.optString("error").orEmpty()
                val msg = json.optString("message").takeIf { it.isNotBlank() } ?: fallback()
                code to msg
            } catch (_: Throwable) {
                "" to fallback()
            }
        }

        fun extractErrorMessage(response: Response<*>, fallback: () -> String): String {
            return extractErrorInfo(response, fallback).second
        }
    }
    /**
     * Asks the server to score a paid image the seller has just uploaded.
     *
     * `200 {cleared: true}` means the image can be sold; `403` with `error` and `message` means it was
     * refused and the object deleted, and `message` is the sentence to show the seller; `503
     * FEATURE_DISABLED` means the server has chat media moderation off, which is not a refusal. The
     * client only calls this when the flag it read from `/api/config/flags` says it is on, so a `503`
     * here means the flag moved under it.
     */
    @POST("api/chat/media-verify")
    suspend fun postChatMediaVerify(
        @Header("Authorization") bearerToken: String,
        @Body body: ChatMediaVerifyRequestDto
    ): Response<ChatMediaVerifyResponseDto>
    // Per-admin permission grants. Every method carries the bearer like the rest of the interface -
    // without it these arrived unauthenticated and the server answered 401 - and returns the whole
    // Response so a refusal's own message can be read instead of a status line.
    @GET("api/admin/permissions/catalog")
    suspend fun getAdminPermissionCatalog(
        @Header("Authorization") bearerToken: String
    ): Response<AdminPermissionCatalogDto>

    @GET("api/admin/users/{uid}/permissions")
    suspend fun getAdminUserPermissions(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String
    ): Response<AdminUserPermissionsDto>

    @POST("api/admin/users/{uid}/permissions")
    suspend fun setAdminUserPermissions(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: AdminPermissionsUpdateDto
    ): Response<AdminUserPermissionsDto>

    /**
     * The signed URL for one chat image, or for one of the server's derivatives of it.
     *
     * `200` carries `url`, and carries `variant` only when the derivative that was asked for is the
     * object being signed. No `variant` means this is the original - the pipeline is off, the
     * derivative was never made, or the message predates it - so a caller falls back to the URI it
     * already has rather than treating the answer as a failure.
     */
    @POST("api/chat/media-url")
    suspend fun postChatMediaUrl(
        @Header("Authorization") bearerToken: String,
        @Body body: ChatMediaUrlRequestDto
    ): Response<ChatMediaUrlResponseDto>

    /**
     * Asks the server to make the derivatives for an image that was just uploaded: a 512 px
     * thumbnail and a re-encoded full copy. Best effort - `200 {derived: false}` carries the code
     * for why nothing was made, and the upload is untouched either way.
     */
    @POST("api/chat/media-finalize")
    suspend fun postChatMediaFinalize(
        @Header("Authorization") bearerToken: String,
        @Body body: ChatMediaFinalizeRequestDto
    ): Response<ChatMediaFinalizeResponseDto>

}

/**
 * Which paid object to score: the chat and the message the seller just sent. The server reads the
 * object's path from the protected document rather than from this body, so a caller cannot point it
 * at someone else's file.
 */
