# Audit tranche reports (6 December 2026)

The five tranche reports of the Android code audit, committed unchanged. Each report is the
reader's own text: findings, the file and line they point at, what is wrong, what the correct
behaviour is, and how to test it. Nothing here is edited, including the parts that later turned
out to be wrong; those are recorded in `docs/FINDINGS_INDEX.md`'s status column instead.

Source: the task agent "HUH Android second reader", transcript events of 7 December 2026 at
11:17, 11:20 and 11:21. The reports were never in the repository before this file.

---

## Tranche 1

```text
TRANCH 1 COMPLETE - all 9 files read end to end, plus PricingDtos.kt (needed to judge the price labels) and a grep of strings.xml + app/build.gradle.kts. Repo default branch, read via github get-file-content. Scope noted: I have not read calls/, and I am dropping CallAdminDashboardScreen.kt, LeaderboardComponent.kt and MinimalCallOverlay.kt from my list.

H25 HIGH, user-visible. ui/screens/MatchActionDeck.kt:275 (label at res/values/strings.xml:179).
What is wrong: the deck takes one `matchCost` int and renders it only on the VIDEO pill. The voice-match card hardcodes `stringResource(R.string.match_fast_1coin)`, which is literally "1🪙 سريع", and the VIP card shows "أولوية 👑" with no price at all. The server price for VOICE is 2 coins (docs/SPEND_JOURNEY.md:91, "VIDEO 3 / VOICE 2 / TEXT 1"; also PricingDto.matchCosts). So the app advertises the TEXT price on the voice button, half the real charge, and shows nothing before a VIP match that also costs more.
Correct: render ServerPricing.matchCost("VOICE", hasGenderFilter, hasCountryFilter) on that card and the VIP cost on the other, from the same PricingDto the primary pill already uses; keep the label as the subtitle only.
Test: set VOICE=2 server-side, open the match screen, compare the two cards; then change VOICE to 4 without an app update and reopen - the card must follow.

H26 HIGH, user-visible, paywall bypass. ui/screens/PrivateChatMessageBubble.kt:306-316 (blur at 314).
What is wrong: a locked paid image is loaded for real with AsyncImage and hidden only by `Modifier.blur(22.dp)`. Two problems. (1) app/build.gradle.kts sets minSdk 24; Modifier.blur needs API 31 (RenderEffect) and is a documented no-op below it, so on Android 7-11 the image renders sharp and unblurred to a buyer who has paid nothing. (2) On every API the full-resolution bytes are already on the device (Coil cache, and the URI is in the message model), so the blur is cosmetic; a proxy or cache read gets the image free. The comment at line 244 claims the message "carries only the price", which is not what the code does.
Correct: the server must not hand the media URI or bytes to a buyer before the charge - send a placeholder, or a server-rendered low-res/blurred thumbnail that is worthless at full size, and swap in the real URI only after the unlock response. Do not rely on a client-side effect for entitlement.
Test: sign in as an account with 0 coins on an API 30 device/emulator, open a chat with a locked paid image: the image is currently readable. Then repeat on API 33 and pull the app cache - the full image is there. Fix passes when neither shows anything but the placeholder.

H27 HIGH, user-visible, money. ui/screens/AgenciesScreen.kt:146.
What is wrong: `withdrawableCoins = userProfile.subAgentsEarningsCoins + userProfile.hostEarningsCoins`. BackendWalletDto also carries `reservedPayoutCoins` (coins already locked by a pending payout request) and `heldCoins`; neither is subtracted. The screen, the payout dialog default (line 808) and the client-side guard at line 912 all use the inflated number, so an agent who already has a 500-coin request pending still sees the old balance as withdrawable and can request it again. Whether that double-pays depends on the server, but the number the user is shown is wrong either way.
Correct: subtract reservedPayoutCoins (and whatever the server treats as unavailable) or, better, have the wallet summary return a single server-computed withdrawableCoins and display that.
Test: request 500 coins, reopen the agency screen: the balance must drop by 500 and the payout dialog must default to the remainder.

H28 HIGH, user-visible, money. ui/screens/AgenciesCards.kt:166.
What is wrong: the sub-agent card shows the agent's commission as `(item.monthlyRevenueCoins * commissionPercent) / 100`, computed on the client with the *viewer's* agentCommissionPercent, and integer-divided. AgencySubAgentDto already carries `agentCommissionEarned` from the server, and that field is never displayed. Whenever a sub-agent's own rate differs from the viewer's, or revenue is not the exact base for the cut, the number is wrong; and the truncation loses up to a coin per row. This is a money number invented on the device.
Correct: display item.agentCommissionEarned.
Test: sub-agent revenue 999 at 20%: card shows 199 now; server value is the truth. Also set a sub-agent rate different from the viewer's and confirm the card follows the server.

H29 HIGH, user-visible, money. ui/screens/AgenciesScreenTabs.kt:208 and ui/screens/AgenciesScreen.kt:833.
What is wrong: the USD equivalent of the withdrawable balance is computed as `withdrawableCoins / 250.0`, a hardcoded 250 coins per USD, in two places. PricingDto.coinsPerUsd and EconomyConfigDto.coinsPerUsd both exist and are ignored, so if the rate is ever changed the payout dialog quotes the wrong dollar amount for real money being withdrawn. Both also use String.format with the default locale, which in ar-* locales renders Arabic-Indic digits inside a dollar figure.
Correct: use the server coinsPerUsd (PricingDto already flows to the client) and Locale.US for the format.
Test: set coinsPerUsd=100 on the server, open the payout dialog: it must say 5.00 for 500 coins, not 2.00.

H30 MEDIUM, user-visible, invented data. ui/screens/AgenciesScreen.kt:779-789.
What is wrong: the admin "add agency stream" dialog builds a LiveStreamRoom entirely on the client - id "agency_admin_${System.currentTimeMillis()}", viewersCount 0, isVip true, host name typed by hand (defaulting to "new agent", line 778) - and pushes it into the browse list with viewModel.addAgencyStreamFromAdmin. Nothing is created on the server: the card is not joinable (no room, no token), the viewer count and VIP flag are invented, and it is a phantom row an operator can mistake for a live broadcast.
Correct: create it server-side (the existing POST /api/streams or a dedicated admin endpoint that returns a real LiveStreamDto) and refresh the list; if the server cannot do it yet, the button should say so rather than fake a row.
Test: add one, then restart the app: it disappears. Tapping it does nothing. Both are the symptom.

H31 MEDIUM, user-visible, money. ui/screens/PrivateChatPaidMediaDialog.kt:224.
What is wrong: `val p = (priceStr.toIntOrNull() ?: 50).coerceAtLeast(1)`. Emptying the price field and tapping send sells the image at 50 coins; typing a number above Int.MAX_VALUE silently sells at 50 too. There is also no upper bound, so a seller can set 2,000,000,000, and the only floor is 1.
Correct: block send with a validation message when the field is empty, unparsable or out of the server's allowed range; never substitute a default price.
Test: clear the field, send: the message must not post at 50. Type 99999999999: same.

H32 MEDIUM, user-visible. ui/screens/PrivateChatPaidMediaDialog.kt:180.
What is wrong: the video picker button promises "اختر فيديو (4 إلى 30 ثانية)" and nothing in the dialog or its send path checks the duration; onSendVideo gets whatever the user picked.
Correct: read the duration (MediaMetadataRetriever) and refuse out-of-range clips here, not only on the server.
Test: pick a 2-minute video and send.

H33 MEDIUM, user-visible, money. ui/screens/PaidVideoBubble.kt:39-42 and 96; ui/screens/PrivateChatMessageBubble.kt:355.
What is wrong: the per-stage price the buyer sees is computed on the device, `Math.round(price * s / 4f)` differences, float math, with a comment asserting it matches the server. Nothing enforces that; a server that rounds differently charges a different number than the button said. Separately, on the image bubble the "unlock" label always shows the full price even after two of four stages are paid, while the charge for that tap is only the remainder.
Correct: have the server return the next stage price (it already knows the stage), or at minimum integer math with one shared helper on both sides; and show the remaining amount on the button after partial payment.
Test: price 33, drag to stage 3: button says what? compare to the wallet delta in the ledger.

H34 MEDIUM, user-visible. ui/screens/PaidVideoBubble.kt:76.
What is wrong: `playable = ... message.mediaUri!!.contains("delivered_paid")` - entitlement is decided by a substring of the URL. A legitimately bought video served from a URL without that marker is shown locked forever; conversely a message whose URI merely contains the marker renders a player. URL shape is not a permission.
Correct: carry an explicit deliveredStage/unlocked field on the message and drive the player from it.
Test: point one message at a valid delivered URL without the marker: it shows as locked today.

H35 MEDIUM. ui/screens/PrivateChatMessageBubble.kt:333-338.
What is wrong: the drag handler advances `lastRequestedStage = stage` before the charge is known to have succeeded. If onUnlock fails (insufficient coins, network), the stage is already marked requested, so continuing the drag cannot retry it - the user is left with a half-revealed image and no way to pay for that quarter except the separate full-unlock button, which quotes the full price.
Correct: set lastRequestedStage only on success (the unlock result must come back to the bubble), or let the gesture retry the same stage while it is unpaid.
Test: 0-coin buyer drags to 50%: no charge lands, and further dragging past 50% never charges the missing stage.

H36 LOW, user-visible, i18n. Hardcoded strings that bypass the 10-language resources: PrivateChatMessageBubble.kt:268 ("تم حذف هذا المحتوى بواسطة الإشراف 🛡️") and :384 ("إبلاغ 🚩"); PaidVideoBubble.kt:85, 98, 111; PrivateChatPaidMediaDialog.kt:180; AgenciesScreen.kt:243 ("VIP Agent") and :688 ("Call Management & Monitoring 📊"). The app has a full string table and these will stay Arabic/English in every locale. I have not touched strings.xml.

H37 LOW, user-visible, invented status. ui/screens/AgenciesScreen.kt:243 shows a "VIP Agent" badge to every agency user; nothing computes it. ui/screens/AgenciesCards.kt:138 renders item.status in green (0xFF00E676) with a green border regardless of the value, so a suspended sub-agent looks active.

H38 LOW. ui/screens/AgenciesScreen.kt:135 and :700: the modal labelled as the platform commission ratio is seeded from the signed-in user's own `agentCommissionPercent` and saved with updateAgentCommissionFromAdmin - it edits that one user, not the platform config. The 5..35% slider range and step are client constants, unrelated to EconomyConfigDto.minPlatformPercent.

H39 LOW, fabricated defaults in DTOs. data/remote/BackendPlatformApi.kt: MatchPartnerDto.age = 21 and countryCode = "SA" (lines ~610-618), LiveStreamDto.hostCountryCode = "SA", AgencySubAgentDto.status = "نشط", EconomyConfigDto.coinsPerUsd = 250 / minPayoutCoins = 500 / payoutHoldHours = 24. These are the same class of bug as the callerCountry default you flagged: any field the server omits is rendered as a real-looking value. Wherever these reach the UI they should be nullable and hidden, not defaulted. Flagging, not fixing.

H40 LOW, user-visible. ui/screens/MatchActionDeck.kt:370-378. `remember { mutableStateOf(liveStreams.firstOrNull()) }` is not keyed on the list, so a dialog opened before the streams arrive keeps a null selection; the confirm button then runs `selectedStream?.let{}` and closes, saving nothing, with no message. Line 372 also pre-fills the agency field with the sample name "وكالة النجوم الدولية" (strings.xml:185), which is saved verbatim if the user does not edit it.

Clean in tranche 1, with what I checked: LiveStreamBrowse.kt (permission flow, empty vs failed vs filtered-empty states, title/category plumbing, no price or balance math of its own); AgenciesScreenTabs.kt beyond H29 (notification and payout list rendering); PaidVideoBubble.kt beyond H33/H34 (player lifecycle: ExoPlayer created in remember and released in onDispose - no leak found). BackendPlatformApi.kt is a DTO/Retrofit surface with no logic beyond create(): logging is BASIC in debug and NONE in release with Authorization redacted, AppCheckInterceptor installed, timeouts 12/20s - that part is right. Its only defects are H39 plus one thing worth a look by the backend owner: SendGiftRequestDto sends coinsCost and giftName from the client and BoostPurchaseRequestDto sends amount, so the server must re-price both; the unlock path does it correctly with expectedPriceCoins/409 PRICE_CHANGED, and the gift path has no equivalent.

Reading tranche 2 next, minus CallAdminDashboardScreen.kt.
```

---

## Tranche 2

```text
TRANCHE 2 COMPLETE. Read end to end: AdminPlatformQueuesTab 1018, MainScreen 723, AyerViewModelAdmin 417, AyerViewModelTypes 60, AgeVerificationGateScreen 453, FriendsScreen 504, ProfileSettingsRows 124, UserProfileBadgesActivityCards 1148, UserProfileSettingsCards 1291, and MainActivity 220. Skipped per your split: CallAdminDashboardScreen.kt. Path correction: MainActivity.kt is at app/src/main/java/com/example/MainActivity.kt, not ui/ - there is no ui/MainActivity.kt. I also read AndroidManifest.xml (needed for H41) and app/build.gradle.kts.

H41 HIGH, user-visible, security. com/example/MainActivity.kt:87-98 + AndroidManifest.xml:32-42.
What is wrong: MainActivity is the exported launcher activity, and handleCallIntent() takes EXTRA_CALL_ANSWER, EXTRA_CALL_ID, EXTRA_CALLER_NAME and EXTRA_CALL_IS_VIDEO straight out of any incoming Intent (both onCreate and onNewIntent) and pushes them into IncomingCallBus.requestAnswer, which AppRootContent turns into viewModel.acceptIncomingCallById. Any app on the device, or any link/adb intent, can make the user's account answer a call by id without the user seeing a ring, and the caller name it supplies is attacker text that the call UI will show. A call is billed per minute, so the effect is a charge and a live mic/camera session the user never consented to.
Correct: treat the extras as a hint only. Before accepting, re-read the call document and require status RINGING, calleeUid == signed-in uid, and an invite that was actually delivered to this device; the accept itself should be a server call that flips the invite, not a client-side join. I cannot read calls/ (your split), so the calls/ owner should confirm whether acceptIncomingCallById already does those checks - if it does, this is only a UX hardening; if it does not, it is a live exploit path.
Test: from adb, `am start -n com.aistudio.ayer.live/.MainActivity --ez EXTRA_CALL_ANSWER true --es EXTRA_CALL_ID <id> --es EXTRA_CALLER_NAME "Bank Support"` with the app signed in and a ringing call pending elsewhere.

H42 HIGH, admin-visible, money and audit trail. ui/screens/AdminPlatformQueuesTab.kt:326.
What is wrong: `paymentRefInput.ifBlank { "PAY-${System.currentTimeMillis()}" }` - if the admin has not typed a wire reference, the app invents one and submits the payout as PAID with it. That fabricated string becomes the only record that real money left the platform, and it looks like a bank reference. It also means the "confirm paid" button never requires evidence.
Correct: for a PAID decision the server endpoint (POST /api/admin/payouts/:id/review) must reject a blank reference, and the client must not generate one. If the reference genuinely does not exist yet, the state should be APPROVED, not PAID.
Test: clear the reference field, press confirm paid: currently a PAY-... reference is stored. Fix passes when the button refuses.

H43 HIGH, fail-open. ui/screens/AdminPlatformQueuesTab.kt:118, and the parameter default at :95.
What is wrong: `val effectiveRole = if (adminRole in AdminRoleScopes.ASSIGNABLE_ROLES) adminRole else AdminRoleScopes.SUPER_ADMIN`. Any role string that is not exactly in the assignable list - a new server role, a casing difference, an empty string from a partial profile - is promoted to SUPER_ADMIN and every admin section, including payouts, roles and user status, becomes visible and actionable. Line 95 compounds it: the composable's default parameter is SUPER_ADMIN, so any caller that forgets to pass the role renders the super-admin surface.
Correct: default to NONE, and treat an unrecognised role as NONE (log it), never as the highest privilege.
Test: pass adminRole="ADMIN" or "" and confirm no sections render.

H44 MEDIUM, fail-open. ui/screens/AdminPlatformQueuesTab.kt:136-141 with the when at :218.
What is wrong: when the role allows no section at all, selectedSection falls back to AUDIT_LOGS, the LaunchedEffect only corrects it when the allowed list is non-empty, and the `when (selectedSection)` block renders the audit-log content regardless of whether AUDIT_LOGS was allowed. A role with zero permissions sees actorUids, targetIds and admin actions.
Correct: render nothing when allowedSections is empty, and gate the when on `selectedSection in allowedSections`.
Test: effectiveRole NONE with a non-empty auditLogs list.

H45 MEDIUM, admin-visible, money default. ui/screens/AdminPlatformQueuesTab.kt:644.
What is wrong: `commissionInput.toIntOrNull()?.coerceIn(5, 50) ?: 20`. Clearing the field, or typing something the digit filter lets through as out of range, silently saves 20% commission for the target. Same class as the fabricated defaults you asked me to keep flagging: a money value invented at the moment of a role grant.
Correct: refuse to save when the field is empty or out of range, and show the valid range.
Test: clear the field, press save roles.

H46 MEDIUM, reward threshold. ui/screens/AdminPlatformQueuesTab.kt:883-884.
What is wrong: `(hoursInputs[level] ?: "0").toLongOrNull() ?: 0L` and the same for views. Clearing one box writes a threshold of 0 for that level, which makes the badge attainable by every account, and nothing checks that levels stay increasing. It is a one-tap way to hand out every badge by accident.
Correct: block save when any field is empty or non-numeric, and validate strictly increasing thresholds client-side before sending (the server should too).
Test: clear level 2 hours, save, then check who earns level 2.

H47 MEDIUM, privacy. ui/screens/AdminPlatformQueuesTab.kt:316.
What is wrong: `req.ibanMasked.ifBlank { req.ibanOrAccount }` - when the server has not produced a mask, the admin screen displays the full bank account or IBAN. The masking is a client display choice, so the full number is also in the response and in memory.
Correct: mask server-side and never send the full IBAN to the admin client; if the mask is empty, show a placeholder rather than the raw value.
Test: any payout whose ibanMasked is empty.

H48 MEDIUM, wrong-person risk. ui/screens/AdminPlatformQueuesTab.kt:540-578.
What is wrong: suspend, ban and reactivate all act on a raw UID typed into a text field, with no lookup, no display of who that account is (name, phone, status), and no confirmation dialog. The reason defaults to a canned string. One mistyped character bans a different account, and the operator cannot see that it happened.
Correct: resolve the UID to a profile first and show the target before the action, then confirm. The server endpoint (POST /api/admin/users/:uid/status) should also require the reason to be non-empty rather than accepting the client's canned text.
Test: type a UID with one character changed and press ban.

H49 MEDIUM, user-visible, invented number. ui/MainScreen.kt:581.
What is wrong: `completedMissionsCount = completedMissionsClaimCount.coerceAtLeast(1)` passes at least 1 to RateUsDialog, so a brand-new user who has claimed nothing is shown a completion count of 1 in the review prompt. The clamp exists to avoid a zero, but it fabricates the number the user reads.
Correct: pass the real count and let the dialog handle zero, or change the dialog copy so it does not quote a count.
Test: fresh account with 0 claims, trigger the rate dialog.

H50 MEDIUM, user-visible, dead control. ui/MainScreen.kt:312-317 and 688.
What is wrong: submitting the top-bar search only switches to the Live tab and clears the query; the query is never passed to the stream list or to any filter, so typing a host's name and pressing enter shows every stream. The control looks like search and does nothing.
Correct: pass searchQuery into LiveStreamBrowseList and filter, or remove the field.
Test: search for a host that is not live and for one that is; both return the same list.

H51 MEDIUM, user-visible, invented data. ui/screens/FriendsScreen.kt:307-311.
What is wrong: sendFriendRequest sends a name and country the sender typed, defaulting to "unknown user" and "world", and FriendCard then displays `friend.name` and `friend.country` as that person's identity. So a user can add someone by UID under any name they choose, and the friend list shows a name the other person never set - a straightforward impersonation surface inside the app ("Support", a friend's real name, etc.).
Correct: the server resolves the display name and country from the target profile by uid and ignores client-supplied values.
Test: add a UID with the name "HUH Support" and see what the list and the chat header show.

H52 MEDIUM, user-visible, invented metric. ui/screens/UserProfileSettingsCards.kt:690-699.
What is wrong: the "profile completion %" is computed on the device from arbitrary weights (avatar 15, name 15, bio 20, country 15, phone 15, email 10, age 10) that exist nowhere else. Two extra defects: a bundled placeholder avatar (`avatarResId != 0`) counts as a real photo, inflating the score, and the "has a real name" test compares against the localized string for "new user", so in any language where that default differs the comparison silently passes.
Correct: compute completeness server-side, or drop the percentage and keep only the suggestions.
Test: fresh account with the default avatar and default name: the card already claims 30%.

H53 MEDIUM, user-visible, claim nothing computed. ui/screens/UserProfileSettingsCards.kt:250-273 and 321-333.
What is wrong: the security card always renders a green "account protected" badge and an "active session" pill, and shows a timestamp and IP/device string supplied by the caller. Nothing in this composable reflects a security state, so the assurance is unconditional. (The old 2FA switch was correctly removed - the comment at :278 says why - but the badges that replaced it make the same kind of claim.) The caller is UserProfileScreen, which is the other reader's file, so the values themselves are worth a look by that reader: if they are invented there, this becomes a higher-severity finding.
Correct: render the badge from a real state, or state only the facts (the timestamp) without the assurance.

H54 MEDIUM, data integrity. ui/screens/UserProfileSettingsCards.kt:1141-1151.
What is wrong: five of the six report reasons are sent to the server as the localized display label ("سلوك غير لائق", or its English translation on an English device), and only child safety sends a stable token (ReportReasons.CHILD_SAFETY). The backend therefore receives a different string per language and per wording change, which breaks grouping, escalation rules and any report that keys on the reason.
Correct: send stable tokens for all six and keep the label for display only.
Test: file one report in Arabic and one in English, then compare what POST /api/reports stored.

H55 MEDIUM, user-visible, invented data. ui/screens/UserProfileBadgesActivityCards.kt:562-564, 700, 793, 828.
What is wrong: every activity row is built with `viewsCount = 0, likesCount = 0`, and the row renders the views count next to an eye icon, so every transaction claims "0 views". The like button then increments a local counter and shows a toast saying the like was logged, while nothing is persisted - the number disappears on recomposition. Both are numbers the user reads that nothing computed or stored.
Correct: drop the views/likes row for transaction entries, or source real counts.
Test: tap like, rotate the device.

H56 MEDIUM, consent + server-side authority. ui/screens/AgeVerificationGateScreen.kt:91-92 and 394; data/remote/BackendPlatformApi.kt SubmitAgeVerificationRequestDto.
What is wrong: two things. (a) The terms and privacy checkboxes start checked whenever the profile carries any previous acceptance timestamp, so a user re-submitting (or a user whose terms changed) can send consent without ever seeing the boxes ticked by them; consent has to be an act for this submission. (b) The request carries `ageYears` computed on the device by AgePolicyUtils, next to the dob. The server must derive the age from dob and ignore ageYears - POST /api/age-verification/submit should compute it and store that. As written, a modified client can submit dob=2000-01-01 with ageYears=30, or the reverse.
Correct: never pre-tick; require an explicit tap; server recomputes.
Test: account with a prior acceptance, reopen the gate: boxes are already ticked.

H57 MEDIUM, user-visible, link nobody verified. ui/screens/UserProfileBadgesActivityCards.kt:981 (also ui/components/LiveStreamShareSheet.kt).
What is wrong: the profile QR and the copyable profile link are built as `https://ayer.app/u/${userProfile.id}`, a hardcoded domain and path with no config and no server involvement. I found no route for `/u/:uid` anywhere in the repo, and a fetch of https://ayer.app/u/test returned 403 from the crawler (inconclusive, could be bot blocking). If that domain is not the product's live web host with that route, every QR code and shared profile link the app hands out is dead.
Correct: take the public profile base URL from the server config and confirm the route exists before shipping the QR.
Test: scan the QR with a phone that is not signed in.

H58 LOW, i18n. Hardcoded strings in a 10-language app: UserProfileSettingsCards.kt:444 ("Preferences & App Settings"); UserProfileBadgesActivityCards.kt:866-868 (the five Arabic highlight tags, which are also the values stored). I have not touched strings.xml.

H59 LOW, user-visible gap. ui/screens/FriendsScreen.kt:331-334: FriendCard accepts `onUnfriend` and never renders a control for it, so there is no way to unfriend from the friends list. The callback is wired at :230 and dead.

H60 LOW, fail-open. com/example/MainActivity.kt:131-134: `userProfile?.status?.trim()?.uppercase() ?: "ACTIVE"` and `underageLocked != true`. A profile that has not loaded its status, or an underage lock stored as anything but a literal true, lets the account into the app. `profileLoaded` only checks the uid, so a partially written profile passes the gate. Correct: require an explicit known status, and treat unknown as blocked.

H61 LOW, crash. ui/AyerViewModelAdmin.kt:166: `val notif = res.getOrNull()!!` on a Result that can be success with a null body - an NPE in the recruit path rather than a notice.

H62 LOW, money display. ui/AyerViewModelAdmin.kt:89: the payout confirmation notice again hardcodes `amountCoins / 250.0` (same defect as H29), and :108 invents `?: 30` for the platform commission in the message when the response omits it.

H63 MEDIUM, safety, fails open. ui/AyerViewModelAdmin.kt:26-28.
What is wrong: startStreamModerationSampling waits up to 20s for the host's local video track and then `?: return@launch` - if the track is late or never publishes, frame sampling never starts, nothing is retried, and neither the host nor an operator is told. The stream then runs with no moderation at all while the UI implies it is sampling.
Correct: retry or fall back to a periodic still capture, and surface the degraded state.
Test: start a broadcast on a slow network and check whether any sample reaches /api/moderation/samples.

H38 UPGRADE (from tranche 1, now confirmed at MEDIUM/HIGH). ui/screens/AgenciesScreen.kt:135 seeds the admin commission slider from `userProfile.agentCommissionPercent` (the signed-in admin's own rate), and ui/AyerViewModelAdmin.kt:105 confirms the save goes to repository.updateEconomyConfigAdmin, which is the platform-wide economy config. So an admin who opens the modal and presses save without touching the slider sets the global agent commission to their own personal percentage. The slider's 5..35 range is also a client constant. Correct: seed from the economy config the screen already fetches (_adminEconomyConfig) and use the server's min/max.

Clean in tranche 2, with what I checked: ProfileSettingsRows.kt (pure SettingRow composable, no state); AyerViewModelTypes.kt (constants match the server: MAX_PAID_MEDIA_PRICE_COINS 1000, leaderboard page 20; toLeaderboardItem copies server fields and invents nothing); AgeVerificationGateScreen beyond H56 (state machine over the statuses, underage lock treated as terminal, sign-out always available); FriendsScreen beyond H51/H59 (loading vs failed vs empty states, no balances); AdminPlatformQueuesTab's gift editor (:914-1002 - rejects empty, non-numeric and zero prices, keeps the old price on an unparsable edit, requires at least one active gift - this one is well built); AyerViewModelAdmin's role gates on every mutation (:98-370 - each checks canWrite*/canReview* before calling the repository, which is the right shape even though the tab's own default is wrong per H43).

Tranche 3 next.
```

---

## Tranche 3

```text
TRANCHE 3 COMPLETE. Read end to end: webrtc/WebRTCManager.kt 832, fcm/AyerFirebaseMessagingService.kt 135, ai/AiTranslationService.kt 90, data/AyerError.kt 21, data/InsufficientCoinsException.kt 31, data/local/ all six (AyerDatabase 101, CallDao 53, NotificationDao 30, PendingWriteEntity 51, TransactionDao 21, UserDao 83), data/model/ReportReasons.kt 16, data/remote/GiftCatalogDtos.kt 140, data/remote/PricingDtos.kt 66 (read in tranche 1 for H25, re-checked here), data/remote/SubscriptionDtos.kt 63, data/repository/GiftCatalogMapper.kt 121.

H65 MEDIUM, user-visible, invented number. fcm/AyerFirebaseMessagingService.kt:103.
What is wrong: `val rewardCoins = data["reward_coins"]?.toIntOrNull() ?: 50` - when the push does not carry the amount, the notification tells the user they have 50 coins waiting. Nothing computed that 50, and the real mission may pay something else or nothing.
Correct: send the amount from the server on every mission push, and when it is missing show the notification without a number rather than a made-up one.
Test: push a daily_mission_claim payload with no reward_coins and read the notification.

H66 MEDIUM, user-visible, fabricated identifiers. fcm/AyerFirebaseMessagingService.kt:53-55.
What is wrong: a missing call_id becomes "call_${System.currentTimeMillis()}", a missing room_name becomes "ayer_1on1_$callId", and a missing caller_id becomes "remote_caller". Those invented values are then used for real: IncomingCallBus.emitIncomingCall, CallRingAck.send(callId), CallPrewarm.warm(callId) and the full-screen ring notification. So a malformed push produces a ringing call that cannot exist: the ring-ack and prewarm go to the server with an id it never issued, and accepting joins a room nobody is in. The caller name also falls back to a generic string, which is fine, but the ids are not.
Correct: drop a push that lacks call_id/room_name and log it; never synthesise an identifier that is then used as if the server had sent it. The server side (whatever emits the FCM data payload for incoming calls) should be the one guaranteeing those fields.
Test: send an incoming_call data push with only type and caller_name.

H67 MEDIUM, user-visible, client-side price list for money items. data/repository/GiftCatalogMapper.kt:30-37.
What is wrong: `resolveCatalog(serverGifts, bundled)` returns the bundled list whenever the server list is empty or every entry is unpriced. The bundled GiftItems carry their own pointsCost, so in exactly the situation where the server has withdrawn the catalog (an admin deactivating every gift, or a failed load) the app keeps offering gifts at app-bundled prices. The user sees a price the server did not set; whether the charge matches depends on the server re-pricing the send, and the two can disagree.
Correct: show an unavailable/retry state instead of a bundled price list. A fallback is fine for emoji and animation assets, not for coins.
Test: empty the catalog via PUT /api/admin/gifts, then open the gift picker.

H68 MEDIUM, privacy. ai/AiTranslationService.kt:44-63 (and the caller: tapping "translate" on a private message, PrivateChatMessageBubble.kt:222).
What is wrong: the full text of a private chat message is sent to a generative model (Firebase AI Logic / Gemini) with no notice to either party and no way to turn it off; the privacy policy would have to disclose third-party AI processing of message content. The model id "gemini-3.8-flash" is hardcoded, so a model rename or a project without that model makes every translation fail silently into the failure path. The cache is in-memory only, which is fine.
Correct: disclose it in the privacy policy and the translate affordance (one line: "translated by AI, message text is sent to Google"), keep the model id in remote config so it can be corrected without a release, and make the failure visible rather than a generic error.
Test: translate a message and inspect the outbound request; then disable the model in the Firebase project and confirm the failure text.

H69 MEDIUM, production reliability - conditional on use. webrtc/WebRTCManager.kt:139-147.
What is wrong: the ICE server list is five Google STUN servers and no TURN. Peer-to-peer media then fails whenever either side is behind symmetric NAT or a carrier-grade NAT, which is the normal case on mobile data in this market, and the failure looks like "the call just never connects". setCustomIceServers exists but nothing in this file supplies credentials, and I cannot see a call site from my tranches (the calls/ package and CallScreen are the other reader's).
Correct: if this manager is still on the call path, fetch TURN credentials from the backend (time-limited, per-user) and pass them through setCustomIceServers; if calls have moved to LiveKit and this class is unused, delete it rather than ship a second, broken call stack.
Test: place a call with one side on mobile data behind carrier NAT and watch ICE gathering - no relay candidate will ever appear.

H70 LOW, privacy. webrtc/WebRTCManager.kt:105 and 269.
What is wrong: `setEnableInternalTracer(true)` is on in every build, and `Log.d(TAG, "New ICE candidate: ${it.sdp}")` writes every local and remote candidate - which contains IP addresses and ports - to logcat. Log.d is not stripped in release.
Correct: enable the tracer only in debug and log candidate counts, not SDP.

H71 MEDIUM, money - needs the caller check that I cannot do from my tranches. data/local/UserDao.kt:25-47.
What is wrong: the local Room copy of the profile carries the money fields and exposes queries that mint or move them on the device: adjustPoints (:25), claimDailyPoints (:28) which also writes lastDailyClaimTime, withdrawHostCoins (:34), addSubAgentWithBonus (:43) with a **default commissionBonus of 250 coins**, and addCommissionEarnings (:46) which adds straight to pointsBalance. If any of these is on a path that decides a balance, a claim or a reward, the client is minting coins; if they only mirror the server's wallet for offline display, they are harmless but still a trap. The call sites are in AyerViewModel.kt / the repository layer, which are the other reader's files, so please have that reader confirm: nothing may grant coins, settle a claim, or decrement an earning locally without the server's answer, and the 250-coin default in addSubAgentWithBonus should be removed regardless because a defaulted reward is one call away from being paid out.
Correct: server-only for every mutation; the local table should be read-mostly, and the daily-claim gate must be the server's lastDailyClaimMs (BackendWalletDto already carries it), never the device clock.
Test: set the device clock forward a day and try to claim the daily bonus twice; then grep for callers of addSubAgentWithBonus.

H72 LOW. data/local/TransactionDao.kt:12-13: getAllTransactions() has no limit and the table is never pruned except clearAll(), so a long-lived account grows an unbounded local list that the profile feed reads into memory.

H73 LOW, privacy at rest. data/local/PendingWriteEntity.kt:22-30: the queued write payload is a plain TEXT column, so report text, chat ids and whatever else the queue carries sit unencrypted in the app's SQLite file. Room encryption or field-level encryption if the queue ever carries message content.

H74 LOW, user-visible. webrtc/WebRTCManager.kt:530-545: when native WebRTC did not initialise, switchCamera takes the "mock" branch, flips isFrontCamera and reports success to the caller. In a release build with a failed init the user taps flip, the icon changes, and the video does not.

Clean in tranche 3, with what I checked: data/AyerError.kt (resId + args design is right, message stays null on purpose so no Arabic leaks into other locales); data/InsufficientCoinsException.kt (spendFailure maps only the server's INSUFFICIENT_COINS code and passes the server's own sentence through); data/model/ReportReasons.kt (child-safety token kept out of resources, compared case-insensitively - this is the correct pattern that H54 shows the other five reasons not following); data/remote/SubscriptionDtos.kt (enabled/coinsPerPeriod/priceUsd all server-published, no client defaults that could promise an allowance); data/remote/GiftCatalogDtos.kt (leaderboard DTO has no follower count or live badge - the fake fields H22 removed are gone; RankDto carries giftDiscountPercent from the server); data/local/AyerDatabase.kt (version 12 with explicit 8->9, 9->10, 10->11, 11->12 migrations, no destructive fallback - correct); data/local/CallDao.kt, NotificationDao.kt, PendingWriteDao (idempotency key unique-indexed, due-ordered replay, dedup on alerts - all sound); AiTranslationService beyond H68 (timeout 30s, cancellation rethrown not swallowed, blank results rejected, cache bounded).

Tranche 4 next: ui/components, 34 files (I will skip MinimalCallOverlay and LeaderboardComponent per your split).
```

---

## Tranche 4

```text
TRANCHES 4 REPORT - ui/components (read end to end, minus the files you assigned to the other reader)

Files read in full: IncomingCallOverlay, ProfileBoostCard, InsufficientCoinsDialog, DailyMissionsCard, RateUsDialog, LiveGiftAnimationOverlay, LiveStreamLayout, LiveStreamModerationSheet, LiveStreamShareSheet, LiveStreamReportDialog, NotificationComponents, UserProfileTopCornerWidget, GiftSurfaces, StreamCategoryMatcher, AnimatedViewerCounter, BroadcastBadgeWidget, CachedLiveStreamVideoCard, BlurredLiveStreamsBackground, ShimmerEffects, SmoothDropdownMenu, StreamCategoryFilterBar, LanguageSelectionMenu, ConnectingRippleAnimation, EarthGlobeSelector, LiveStreamEmojiPicker, Real3DGlobe, plus the small ones (GiftSoundPlayer, MembershipBadge, RankChip, UserAvatar, CommonComponents, AyerSearchBar, FloatingReactionsOverlay). Not opened, per your split: MinimalCallOverlay, LeaderboardComponent, CallAdminDashboardScreen.

27 findings, H75-H101. Two HIGH.

H75 - HIGH - user-visible - LiveStreamReportDialog.kt:307-312
What is wrong: the submit button sets isSubmittedSuccess = true on the same line it fires onSubmitReport, and isSubmitting goes back to false immediately. Nothing awaits the call. The dialog then shows the green "report sent" card regardless of what happened on the network, and the caller cannot report failure back into the dialog because the callback returns Unit. For the child-safety path this means the user is told a safety report was filed when it may never have left the device.
Correct: onSubmitReport should be suspend (or take a callback) and return a result; only set isSubmittedSuccess on success, show a retry state on failure, and keep the dialog open. The server side that has to hold this: the report endpoint (POST /reports or equivalent behind BackendPlatformApi.reportStream) must return an id and a non-2xx on failure, and the client must treat a missing id as not submitted.
Test: airplane mode, open a stream, report a reason, submit. Today: "report sent" appears and stays. Expected: an error with retry, and nothing marked sent.

H76 - HIGH - user-visible - CachedLiveStreamVideoCard.kt:578
What is wrong: `stream.previewBadge.ifBlank { "💎 بث معتمد" }` - when the server sends no preview badge, the client invents "certified broadcast" for every agency stream. A verification label is a trust claim; the client is manufacturing it. Same class as the fabricated defaults we have been collecting, but this one asserts editorial verification rather than a number.
Correct: render the badge only when stream.previewBadge is non-blank; otherwise show nothing (or the plain agency marker). If a default label is wanted, the server's room payload should carry it - the live-rooms endpoint should always populate previewBadge for verified rooms and leave it empty for unverified ones, so the client never has to guess.
Test: seed a room with isAgencyStream = true and previewBadge = "". Card currently shows "💎 بث معتمد". Expected: no badge.

H77 - MEDIUM - user-visible - LiveStreamLayout.kt:131-147
What is wrong: LiveStreamBasicLayout ships invented defaults that render as real data: streamTitle "بث مباشر تعارف وتواصل 🌟", streamResolutionText "1080p 60fps HD" (shown as a quality badge at line 499, measured by nothing), hostName "سارة أحمد", hostCountry "السعودية 🇸🇦", a pinned announcement that reads like a live moderator message, and userCoinsBalance = 350. The parameters at lines 137-138 even carry a comment saying an invented viewer or points count must never appear when a caller forgets to pass the real one - and then the coin balance three lines below breaks exactly that rule.
Correct: userCoinsBalance must have no default (or default to 0 with the badge hidden until a balance is known); quality label, host name, host country and pinned notice should be required or nullable, and the quality badge should only render when a real measured resolution exists.
Test: call LiveStreamBasicLayout() with only onCloseStream. Today the header shows "رصيدك 350" and a "1080p 60fps HD" badge. Expected: no balance, no quality claim.

H78 - MEDIUM - user-visible - LiveStreamLayout.kt:991
What is wrong: the chat pill renders `if (message.isGift) "VIP" else "Lv.7"`. Every ordinary chat message therefore carries a "Lv.7" level badge for its sender. The level is a constant; nothing about the sender is consulted. On a live stream every viewer sees everyone else as Lv.7.
Correct: the badge should come from the sender's real level on the message (a field the chat message payload should carry), and render nothing when absent. Server side: the stream-chat message payload should include the sender's level so the client stops inventing one.
Test: post two chat messages from two different accounts. Both show Lv.7.

H79 - MEDIUM - user-visible - ConnectingRippleAnimation.kt:312, 327-331
What is wrong: ConnectingStatusBanner shows `"${latencyMs}ms ⚡"` with latencyMs defaulting to 24, and cycles three phase strings on a 4.5s timer ("connecting to server and encrypting P2P channels", "checking compatible candidates in $destinationLabel", "WebRTC key exchange"). Neither number nor phase reflects anything measured; the banner narrates a connection handshake it is not observing, including an encryption claim. Users read "24ms" as their connection quality.
Correct: pass real measured RTT (or hide the latency pill when none exists - no default), and drive the phase text from actual call state if any exists; otherwise drop the phase line rather than script it. The encryption claim should only appear if the call path really is P2P-encrypted (see H69 on STUN-only ICE).
Test: call the banner with no arguments. Today: "24ms" and a rotating set of technical stages.

H80 - MEDIUM - user-visible + safety - LiveStreamModerationSheet.kt:661-670, with strings.xml:1072, 1070-1071
What is wrong: the sheet's bottom panel is a fixed "نظام الحماية الفوري نشط" card whose description says every comment is checked the moment it is sent against the restricted keywords and blocked users; the clear-chat card says clearing deletes all previous messages from the stream screen for all viewers in real time. The sheet's own contract is local sets (blockedUsers: Set<String>, restrictedKeywords: Set<String>) with callbacks onBlockUser/onAddKeyword/onClearChat, so unless the caller pushes these to the server, both statements describe effects the client cannot produce: a blocked viewer's messages still reach other viewers, and keyword filtering only affects the host's own view.
Correct: if enforcement is server-side, the sheet is fine and I could not confirm it from these files - then the moderation endpoints must be the authority: the stream-chat send handler must check the room's blocked-user list and keyword list before accepting a message (so the message never reaches any viewer), and clear-chat must be a server call that deletes the room's messages for everyone and emits the system notice. If enforcement is client-only, both strings must be rewritten to say what actually happens ("messages from these users are hidden on your device").
Test: from account A block account B in the sheet, then have B post from another device while a third account watches. If the third account sees B's message, the panel is false.

H81 - MEDIUM - safety - LiveStreamModerationSheet.kt:97-99, 257-261, 296
What is wrong: blocking is keyed on the display string. blockedUsers and activeViewers are List<String>/Set<String> of names, the free-text field at 257 passes whatever the host typed straight to onBlockUser, and the one-tap chips pass viewer display names. Blocking "أحمد" blocks every viewer named أحمد, and a blocked viewer changes their name to escape. Names are also not unique identifiers anywhere in the data model.
Correct: block by user id, keep the name for display only, and have the block action take the uid from the viewer entry. Server side: the block endpoint should accept a target uid and the room payload's viewer list should carry uids, not just names.
Test: two accounts with the same display name in one room; block one via a viewer chip. Both disappear from the host's view.

H82 - MEDIUM - data integrity - LiveStreamReportDialog.kt:77-84
What is wrong: the reason list pairs a label with a value, and only child safety uses a stable token (ReportReasons.CHILD_SAFETY). The other six send context.getString(...) as the value, so the server receives the Arabic display string as the reason code. Any translation, wording change or locale switch silently changes the stored reason; if the backend matches on English tokens those six arrive as unrecognised Arabic text.
Correct: every reason should send a stable token, with the label kept for display only. Server side: the report handler should validate reason against a closed token set and reject unknown values, so a client sending a label fails loudly instead of filing an unmatchable report.
Test: submit "harassment" and inspect what the API receives; it is "التحرش" (or whatever the resource says), not a token.

H83 - MEDIUM - user-visible - LiveStreamReportDialog.kt:87
What is wrong: selectedReason defaults to reportReasons[0], and child safety is deliberately first because the backend escalates it as urgent. So a user who opens the dialog and presses submit without touching the list files a child-safety report. Combined with H75 (submit always claims success) the most severe report type is the one that is easiest to send by accident.
Correct: no preselection - start with null and keep the submit button disabled until a reason is chosen, or preselect the least severe generic reason ("other") instead of the escalation path.
Test: open the report dialog, press submit immediately. Today: a child-safety report is filed.

H84 - MEDIUM - user-visible - UserProfileTopCornerWidget.kt:152, 169-176
What is wrong: the corner widget that shows the user their own account always draws R.drawable.img_user_avatar (a bundled stock image) and always draws the green online dot. The user's real photo never appears, and the online indicator is unconditional - it says "online" for everyone, always. Note the codebase already has the honest version of this in UserAvatar.kt (UserInitialAvatar with real URL, monogram fallback), so the fix is to use it here.
Correct: pass the profile's imageUrl/avatarResId into UserInitialAvatar, and render the status dot only from a real presence value.
Test: set a profile photo, return to the main screen. The corner still shows the stock avatar.

H85 - MEDIUM - user-visible - NotificationComponents.kt:253 and :643
What is wrong: coin amounts render as "+${amountCoins} 💎". Everywhere else in the app coins are 🪙 ("1🪙 سريع", gift costs, "رصيدك %1$s" with a coin) and 💎 is used for stream support points/diamonds (LiveStreamLayout.kt:741, docs/SPEND_JOURNEY.md). So a commission payout or referral bonus of coins is displayed in the diamond glyph, the unit the app uses for a different balance. On a payouts/referrals notification that is a money-display error.
Correct: use the coin glyph for amountCoins; if any notification type carries diamonds, it needs its own field and glyph. Server side: the notifications payload should name its unit rather than leaving the client to assume one.
Test: trigger a referral or commission notification and compare its glyph with the coin balance badge.

H86 - MEDIUM - user-visible - LiveStreamShareSheet.kt:136
What is wrong: `val streamShareUrl = "https://ayer.app/live/${stream.id}"` - the share target is assembled on the client from an unverified route, and stream.id is interpolated raw. Every share, copy-link and system-sharesheet action distributes that URL. Earlier in this audit I fetched https://ayer.app/u/test and got CRAWL_HTTP_403, which is inconclusive for that path; I could not verify /live/<id> either. If the web app has no such route, every share link is dead on arrival, and the failure is invisible to the sharer.
Correct: the room payload should carry a canonical shareUrl issued by the server (or the share sheet should be removed until the web route exists), and ids should be URL-encoded. Test the route once with a real room id before shipping.
Test: open a stream, copy link, open it in a browser. Confirm it resolves to that stream.

H87 - MEDIUM - privacy - BlurredLiveStreamsBackground.kt:48-111
What is wrong: this component is documented as the background for the login and registration screens and it renders full CachedLiveStreamVideoCard instances - host display names, stream titles, country, viewer counts and live duration - for real rooms. Two problems: (a) unauthenticated screens are publishing other users' names and stream titles before the viewer has an account or has agreed to anything, and (b) it builds 20 duplicated entries per row (40 cards, `List(20) { index -> baseStreams[index % baseStreams.size] }`) with two scrollBy loops ticking every 16ms and every card running its own infinite transitions - heavy for a login screen.
Correct: decide whether the pre-auth lobby is intended; if it is, the endpoint serving it should be public and explicitly documented, and it should return only what the login screen needs. If not, use the ambient backdrop (StreamRoomAmbientBackdrop) instead of real room data. Either way, drop the 20x duplication and animate the offset instead of scrolling a lazy list every frame.
Test: log out and watch the login screen; real host names and titles scroll behind the form.

H88 - MEDIUM - user-visible - StreamCategoryFilterBar.kt:164-172 vs StreamCategoryMatcher.kt:31-32
What is wrong: two different matching rules for the same category. The chip count uses `it.category.equals(alias, ignoreCase = true)`, while the actual filter uses `category.contains(alias, ignoreCase = true)`. A room categorised "ألعاب وجيمنج أونلاين" is counted as not-Gaming but is shown when Gaming is selected, so the count pill says 3 and the list shows 5. The count is also computed over allStreams, i.e. whatever page is loaded, so it is a count of loaded rooms, not of live rooms in that category.
Correct: one shared matcher used by both (StreamCategoryMatcher already exists and is documented) and the count taken from the server if it is meant to represent the whole lobby - the live-rooms endpoint should return a per-category count alongside the page.
Test: pick a category with a partly-matching room. Compare the pill number with the number of cards.

H89 - MEDIUM - user-visible - EarthGlobeSelector.kt:122-160, 251-263
What is wrong: country selection is computed inside an awaitPointerEventScope loop that runs on every pointer event while pressed, so dragging across the globe fires onCountrySelected dozens of times, once per move, with a different country each time. Separately, the selected-country marker is drawn at a fixed offset from centre (`Offset(center.x + 20f, center.y - 10f)`) instead of at the tapped point, so the marker never marks what was selected.
Correct: select on tap-up (detectTapGestures), not on move; and project the marker from the selected country's coordinates. Also the selection itself is five hardcoded lat/lon boxes mapping to SA/EG/AE/EU/US/GLOBAL, which is fine as a toy but should not be presented as country selection without the country list behind it.
Test: drag across the globe and watch the country change on every move.

H90 - MEDIUM - user-visible - Real3DGlobe.kt:610-645
What is wrong: with enableGestures = true (the default), clicks are detected from `onDragEnd` when totalDragDistance < 8f. detectDragGestures only starts a drag after touch slop is exceeded, so a plain tap never reaches onDragStart/onDragEnd and onClick is never invoked. The globe's tap action is effectively dead in its default configuration; only when enableGestures = false does the Modifier.clickable path work.
Correct: use a combined gesture (detectTapGestures + detectDragGestures in the same pointerInput, or pointerInput with awaitEachGesture) so tap and drag are both handled.
Test: tap the globe on a screen that passes enableGestures = true (the default). Nothing happens.

H91 - MEDIUM - user-visible - LiveStreamEmojiPicker.kt:133-137, 396
What is wrong: the VIP sticker set is bundled in the client with hardcoded badges ("VIP", "SUPER", "TOP 1", "EXCLUSIVE") and the stickers are sent as chat text - "👑 [VIP HOST KING] 👑", "🦁 [LION ROAR 500X] 🦁". Nothing in this file checks a subscription or entitlement, and nothing stops the same text being typed by hand. So the VIP markers, including "TOP 1", are client-authored status that any account can display, and the server stores and forwards it. Line 396 also defaults a missing badge to "VIP".
Correct: gate the VIP category on the subscription state that already exists (SubscriptionStatusDto.active) and render the badge from the server's label (MembershipBadge.labelFor already does this). Server side: the stream-chat send handler should reject or strip entitlement-tagged text from accounts without the entitlement, otherwise the badge is cosmetic and forgeable.
Test: on an account with no subscription, send a VIP sticker. It renders with the VIP badge for everyone.

H92 - LOW - user-visible - RateUsDialog.kt:75, 80
What is wrong: rating is preselected at 5 and completedMissionsCount defaults to 3. A user can press submit without choosing anything and record a 5-star rating they never gave; the mission count shown in the header can also be the default rather than the real count (the caller-side clamp I flagged in H49 is the same family).
Correct: start rating at 0 with submit disabled until a star is tapped, and make completedMissionsCount required.
Test: open the dialog and press submit. A 5-star rating is recorded.

H93 - LOW - safety - CommonComponents.kt:101
What is wrong: AgeVerifiedBadge() takes no parameters and always renders the green "verified adult" chip. Correctness depends entirely on every caller remembering to gate it; there is no state in the component that can make it tell the truth.
Correct: take the verification state as a parameter and return early when it is false, the way MembershipBadge.labelFor does for subscriptions.
Test: render AgeVerifiedBadge() on an unverified account; it shows verified.

H94 - LOW - user-visible - BroadcastBadgeWidget.kt:98-125
What is wrong: status: MyBadgeStatusDto? is nullable, and when it is null the widget renders level "—" with 0:00 broadcast hours, 0 views and empty progress bars. A not-yet-loaded badge therefore looks like a creator who has never broadcast, not like loading.
Correct: render a skeleton (ShimmerBox already exists) or nothing while status is null, and only show zeros when a loaded status really says zero.
Test: open the profile with the badge request failing or pending. It reads 0:00 / 0.

H95 - LOW - user-visible - CachedLiveStreamVideoCard.kt:288-298, 498
What is wrong: nothing is cached. The card waits initCacheDelayMillis (350ms by default) and then shows an ambient gradient backdrop with the host's monogram - there is no video surface, no player, no cache. The skeleton is a fixed delay, so every card flashes a loading state that corresponds to no work. The "LIVE" pill at 498 is also unconditional.
Correct: name it for what it does (a preview card), or drop the artificial delay so the list does not flash; and only show LIVE when the room is actually live.
Test: scroll the lobby; every card skeleton-flashes for ~350ms regardless of network.

H96 - LOW - user-visible - LanguageSelectionMenu.kt:227-230, 303-305, 197, 210, 273
What is wrong: tapping a language calls onLanguageSelected immediately and the Apply button calls it again on the same value, so the setting is applied twice and the Apply button does nothing the first tap did not already do. The sheet is also the one screen that cannot localize itself: "لغات مدعومة حالياً", "إغلاق", "اتجاه من اليمين لليسار (RTL)", "المحدد" are hardcoded Arabic while the rest of the labels use AppStrings.
Correct: either apply on tap and remove the button, or hold the choice and apply only on the button; and route these labels through AppStrings/AppCopyText like the neighbouring strings.
Test: tap English, then press Apply. The language changed on the tap.

H97 - LOW - user-visible - AnimatedViewerCounter.kt:245-254
What is wrong: the delta popup is shown, then `delay(1200)` then hidden, inside LaunchedEffect(baseCount). A second count update during that delay cancels the effect mid-delay, so showDeltaAnimation can stay true with the old lastDelta and the badge stays scaled up with a stale "+N" on screen.
Correct: hide the popup in a finally block or drive it from a keyed animation instead of a delay inside the effect.
Test: drive baseCount up several times within a second; the +N sometimes never disappears.

H98 - LOW - user-visible - LiveGiftAnimationOverlay.kt:105-107, 136, 249
What is wrong: the sound plays from LaunchedEffect(soundName) and the trails/particles are remembered on gift.id. Sending the same gift twice in a row does not change either key, so the second gift is silent and its confetti does not replay. The centre card still shows, so the user sees a gift with no sound and no burst.
Correct: key these on the gift event (a send id / counter), not on the gift's identity.
Test: send the same gift twice quickly. The second is silent.

H99 - LOW - user-visible - LiveStreamLayout.kt:651
What is wrong: the follow button on the host chip is labelled stringResource(R.string.livestream_resume) = "متابعة" - "resume/continue" rather than "follow". It reads like a resume-playback control next to a person's name.
Correct: a dedicated follow label.
Test: read the host chip's button on a live room.

H100 - LOW - cosmetic - Real3DGlobe.kt:1186-1193, 944-972
What is wrong: LiveStreamGlobeBackground accepts backgroundStreams and onSelectStream and never uses either, so a caller passing rooms expecting them to appear on the globe gets an empty globe with no error. Inside Real3DGlobe the "matchmaking" arcs connect a hardcoded hub city to every visible city while isSearching, which reads as live connection activity that does not exist.
Correct: drop the unused parameters or implement the markers; keep the arcs clearly decorative or drive them from real match data.
Test: pass three rooms into LiveStreamGlobeBackground. Nothing renders for them.

H101 - LOW - LiveStreamReportDialog.kt:66-68
What is wrong: streamId and streamTitle are parameters of the dialog and neither is referenced in the body (only hostName is). The report payload is (reason, details) with no stream reference, so unless the caller closes over the id the report cannot be tied to the room it is about.
Correct: include the stream id in onSubmitReport's payload, or remove the parameters so the omission is visible.
Test: grep the composable body for streamId - no use.

Clean in tranche 4, with what I checked
- GiftSoundPlayer.kt: one MediaPlayer at a time, released on completion and on dispose, missing asset returns silently, release is exception-safe. The getIdentifier(name, "raw", ...) pattern looked like a resource-shrinking hazard (release has isMinifyEnabled = true and isShrinkResources = true), so I checked: app/src/main/res/raw/keep.xml exists and explicitly keeps the gift animation and sound names for exactly this reason, and proguard-rules.pro keeps the model classes. Correct as written; do not "fix" it.
- GiftSurfaces.kt: rows arrive resolved against the catalog, unknown gifts fall back to a generic emoji, a failed feed shows a message with retry instead of silently vanishing, and a quiet feed stays hidden. Clean.
- MembershipBadge.kt / RankChip.kt: labels and progress come from the server DTOs, nothing hardcoded, inactive subscription renders nothing, progress coerced. Clean.
- UserAvatar.kt: real URL or explicit non-stock drawable, otherwise a deterministic monogram; stock placeholders are explicitly excluded; StreamRoomAmbientBackdrop uses the same rule. This is the honest-avatar reference implementation the corner widget should use.
- ShimmerEffects.kt, SmoothDropdownMenu.kt, FloatingReactionsOverlay.kt, AyerSearchBar.kt, StreamCategoryMatcher.kt (as a matcher), ConnectingRippleAnimation.kt canvas itself: clean, no fabricated values, no leaks; animations are all cancellable.
- IncomingCallOverlay.kt, ProfileBoostCard.kt, InsufficientCoinsDialog.kt, DailyMissionsCard.kt: reported as clean earlier in this tranche's reading; DailyMissionsCard takes rewards and progress from the server mission model and gates the claim button on missionRewardsEnabled.

One cross-cutting note for the fix owner: three separate places render a status the client invents for another person - "Lv.7" (H78), the VIP/TOP 1 sticker badges (H91), and the online dot (H84). The durable fix is one rule: any badge shown next to a user's name comes from the server payload for that user, and renders nothing when the field is absent.

Next: tranche 5 (util/, ui/text, ui/theme), then the exact coverage table.
```

---

## Tranche 5

```text
TRANCHE 5 REPORT (util/, ui/text, ui/theme) + FINAL COVERAGE TABLE

15 findings, H102-H116. One release-only breakage, three privacy items, two crash/ANR risks.

H102 - HIGH (release vs debug) - AccountDeletionReauth.kt:81
What is wrong: resolveWebClientId() looks the Google client id up by name - `context.resources.getIdentifier("default_web_client_id", "string", context.packageName)`. That string is generated by the Google services plugin and referenced nowhere in code by its R constant, so resource shrinking cannot see it. The release build runs isMinifyEnabled = true AND isShrinkResources = true (app/build.gradle.kts:109-113). res/raw/keep.xml exists but keeps only `@raw/*` - it does not keep this string. So a release APK can ship without default_web_client_id, resolveWebClientId returns null, reauthenticate() returns failure at line 34, and account deletion is impossible in release while every debug build works. This is the same failure mode the keep.xml comment describes for gift assets, one resource type over.
Correct: reference the resource directly (R.string.default_web_client_id) so the shrinker keeps it, or add tools:keep="@string/default_web_client_id" to a keep.xml. Note the login screen has the same lookup and a dedicated error string for it (strings.xml:29), so the same fix should cover both call sites.
Test: build a release variant, sign in, start account deletion. Debug asks for reauth; release fails with the "reauth" error before any credential UI appears.

H103 - MEDIUM - SecurityUtils.kt:14-24
What is wrong: hashSecret uses PBKDF2-HMAC-SHA256 at 31,000 iterations, and the hashing happens on the client. 31k is roughly 1/20th of current OWASP guidance for PBKDF2-SHA256 (600k) and a stolen device can brute-force the stored salt+hash offline at that cost. Whether this is acceptable depends entirely on where the value goes: if this hash is what the server stores as the credential, the server must do the KDF itself and the client must send the secret over TLS instead.
Correct: raise iterations to the current guidance (and store the iteration count in the string, which it already does, so old hashes keep verifying), and confirm the server never trusts a client-computed hash as proof of knowledge. If this protects a local PIN or app lock, keep the KDF but treat the prefs file as attacker-readable.
Test: time hashSecret on a mid-range device; at 31k it is fast enough that offline guessing is cheap.

H104 - MEDIUM - privacy - StorageMediaHelper.kt:58-70
What is wrong: the code documents that private chat media lives under private_chats/{chatId}/{uid}/{messageId}.{ext} and that "any signed-in account can READ this prefix". Combined with upload() returning `ref.downloadUrl` - a permanent tokenised URL - private chat images and voice notes are readable by any authenticated user who obtains the URL, and that URL never expires. Paid media is correctly separated onto the client-unreadable paid_media prefix, so the mechanism exists; ordinary private chat media does not use it.
Correct: the storage.rules for private_chats should check that the reader is a participant of that chat (or that the uid segment matches the reader), and delivery should go through a backend endpoint that mints a short-lived signed URL after checking participation. Server side: that endpoint is the one to build; the client change is to store the media path rather than a download URL.
Test: copy a chat image URL, sign in as an unrelated account, open it. It loads.

H105 - MEDIUM - crash - StreamModerationSampler.kt:43-59
What is wrong: the VideoSink stores the incoming VideoFrame in an AtomicReference and the loop reads it up to 45 seconds later, calling frame.buffer.toI420() and finally buffer.release(). LiveKit/WebRTC VideoFrame and its buffer are only valid during the sink callback unless retained; storing the reference without frame.retain() means the sampler can read a buffer the capturer has already recycled - garbage frames at best, a native crash at worst, and release() is then called on a buffer it does not own.
Correct: call frame.retain() when storing and frame.release() in a finally after conversion, replacing (and releasing) any frame already held in the reference. That is the documented ownership contract for VideoSink.
Test: broadcast for a few minutes on a busy device and watch for native aborts or corrupted moderation samples.

H106 - MEDIUM - privacy - StreamModerationSampler.kt:22-40
What is wrong: the app now sends a JPEG of the broadcaster's live camera to the backend every 45 seconds. Nothing in the file says the user is told, and nothing bounds what the backend keeps. That is the right thing to build for moderation, but it is also image data leaving the device during a broadcast, and a user who is told "your stream is private to the room" would be surprised.
Correct: disclose it once in the broadcast-start flow (or the terms) and have the backend store samples only for the review window with an explicit retention period. Server side: the moderation endpoint should record who was sampled, when, and delete the frame after the verdict unless it is escalated.
Test: start a broadcast and watch backend traffic - one frame per 45s of the local camera leaves the device.

H107 - MEDIUM - ANR/crash - VoiceAudioHelper.kt:140-157
What is wrong: for a remote voice note (an https URL, which is now the normal case after Storage upload) the player is built with `setDataSource(remoteUrl)` then synchronous `prepare()` then `start()`, inside a @Synchronized method, on whatever thread the caller uses. prepare() for a network source performs the network fetch and blocks; on the main thread that is a NetworkOnMainThreadException or an ANR, and holding the object's monitor for the whole fetch blocks stopPlayback() and release() from any other thread.
Correct: use prepareAsync() with an OnPreparedListener that calls start(), keep the @Synchronized scope to the state handoff rather than the network call, and stop/release the player on failure or cancellation.
Test: tap play on a voice note received from another device on a slow connection; the UI freezes for the duration of the fetch.

H108 - MEDIUM - privacy - AyerNotificationManager.kt:136-146
What is wrong: the chat notification puts the full message text in the notification, with BigTextStyle and setDefaults(DEFAULT_ALL), and never sets a visibility. On Android that means the message body is shown on the lock screen to anyone holding the phone.
Correct: set VISIBILITY_PRIVATE (or SECRET) so the body is hidden until unlock, and let a user preference choose whether previews appear at all. The same applies to the mission and system notifications, though those carry no other person's words.
Test: lock the device, have another account send a message; the text appears on the lock screen.

H109 - LOW - user-visible - AyerNotificationManager.kt:149-152
What is wrong: the notification id is `("chat_$senderName".hashCode())`, keyed on the sender's display name. Two different people with the same display name overwrite each other's notification, and a sender who changes their name produces a second notification for the same conversation.
Correct: key on the chat id (or the sender uid) so one conversation is one notification.
Test: two accounts with the same display name message you; only one notification remains.

H110 - LOW - AyerNotificationManager.kt:192-199, 124
What is wrong: sendSystemNotification takes `coinsBadge: String?` and never uses it - callers passing a coin amount get a notification without it. All five builders also use R.drawable.ic_launcher_foreground as the small icon, which is an adaptive-icon foreground (a colour image) and is rendered by the system as a white silhouette, so the status bar shows a blank blob.
Correct: use a dedicated monochrome notification icon, and either use coinsBadge in the subText or remove the parameter.
Test: trigger any notification and look at the status bar icon.

H111 - LOW - QrMatrixGenerator.kt:20
What is wrong: `content.trim().ifBlank { "https://ayer.app" }` - a blank input silently produces a valid, scannable QR code pointing at the marketing site instead of failing. Anything that renders this QR for a missing invite code or profile link will produce a code that scans to the wrong destination.
Correct: return a failure (or an empty matrix) for blank content so the caller shows "could not generate" rather than a working code for the wrong URL.
Test: call encode(" ") and scan the result - it opens ayer.app.

H112 - LOW - fail-open by design, enforcement must be server-side - AppCheckInterceptor.kt:18-30
What is wrong: when a token cannot be fetched within 4 seconds (or Firebase is not initialised), the request proceeds without the X-Firebase-AppCheck header, and getToken(false) returns the cached token which may be stale. The file is honest that the server decides. The consequence is that App Check is advisory from the client's side: a scripted client simply omits the header.
Correct: the money routes must require the header and reject when it is missing or invalid, and APP_CHECK_MONEY_MODE should be on before those routes are exposed. The client behaviour is fine once that is true.
Test: call a money endpoint with no header from outside the app; if it succeeds, enforcement is off.

H113 - LOW - AgePolicyUtils.kt (whole file)
What is wrong: the +18 gate is entirely client-side. evaluateDob is well built (non-lenient calendar catches 31 February, Arabic-Indic digits normalised, future dates rejected, UTC comparison), but nothing here binds the answer to the account: a modified client can send any DOB, and the server has no reason to distrust it because the client is the only validator.
Correct: the profile write endpoint must validate the DOB with the same rules and store a server-computed adult flag that gating reads; the client check stays as UX. Also worth a sane upper bound (a 1900 birth year passes today).
Test: write a DOB of 2020-01-01 through the API and check whether the server accepts it.

H114 - LOW - AyerInAppReviewManager.kt:57-85
What is wrong: preWarmReviewInfo is a process-wide static fetched once at init and consumed once; Play's ReviewInfo is tied to a request and can go stale, and the completion listener for launchReviewFlow ignores success - `addOnCompleteListener { _ -> ... onComplete() }` - so a failed launch is indistinguishable from a completed review. The user taps "rate us", the sheet closes, and no review dialog ever appears.
Correct: check task.isSuccessful on the launch result, clear the cached ReviewInfo when it fails, and fall back to the Play Store page so the tap always does something visible.
Test: open the rate dialog after the app has been running a long time; the review sheet sometimes never appears.

H115 - LOW - MediaImageHelper.kt:22-86
What is wrong: picked photos are compressed to a base64 data URI up to 175 KB and (per StorageMediaHelper's own comment) written into the chat message document. Every chat listener then downloads the whole payload, the document approaches the 1 MiB limit, and there is no CDN or thumbnail. The compression itself is careful (bounds decode, sample size, quality ladder, recycle in finally), so this is about transport, not correctness.
Correct: upload through StorageMediaHelper.upload() once the bucket is enabled and keep the data URI only as the documented offline fallback.
Test: send three photos in one chat and watch the message document size.

H116 - MEDIUM - user-visible - ui/text/ModelCopyText.kt:27-32
What is wrong: `UserProfile.agencyLevelText()` falls back to a badge when the profile has no agency level: R.string.rank_diamond_lv4 for an agent, R.string.rank_basic_lv1 otherwise. That fallback is what UserProfileTopCornerWidget renders next to the user's own name, so every agent without a level is shown a "Diamond Lv4" rank they have not earned. It is a rank claim, not a placeholder.
Correct: return null (or a neutral "no rank") when agencyLevel is blank, and let the caller hide the chip. If a starter rank really is assigned, the server should send it as agencyLevel so it appears the same way on every surface.
Test: open the main screen on an agent account whose agencyLevel is empty; the corner shows Diamond Lv4.

Clean in tranche 5, with what I checked
- InFlightGate.kt: correct double-tap gate, per-action, released in finally. WriteAck.kt: bounded ack wait that treats a timeout as queued while real failures still throw; write never cancelled. Both exactly as documented.
- CrashReporter.kt: cancellations excluded, text bounded to 500 chars, uid only, every call wrapped so reporting can never cause a failure.
- FirestoreErrorHandler.kt / FirestoreClients.kt: email redacted in both the provider list and the auth block, uid kept deliberately, persistent cache configured once per database id and a failure logged rather than thrown.
- AppPreferencesStore.kt, AppCopyOverrides.kt, SharedPreferencesAppCopyCache.kt: clean. The override table is fallback-safe (blank or missing key renders the bundled string), ETags are per language, a corrupt cache decodes to no overrides, and the fetch result is a sealed type so a failure cannot wipe the table.
- AppCheckInitializer.kt: debug token only inside BuildConfig.DEBUG, Play Integrity in release, Firebase absence handled.
- AuthExtensions.kt, PermissionSettings.kt: correct listener lifecycle; settings intent handles the non-Activity context.
- MediaRenditionHelper.kt, VideoRenditionHelper.kt: tier/stage maths sound, source bitmap reused for the full-quality tier, transformer cancellation wired, partial exports deleted on failure. The video doc admits a modified client could upload wrong cuts and leans on reports/refunds, which is a business decision, not a code defect.
- ui/text/AppCopyText.kt, ui/text/UiText.kt: the Resource/Dynamic split is applied consistently and resolves with the user's locale; copy keys are restricted to text that must change between releases.
- ui/theme/Color.kt, Theme.kt, Type.kt: token sets with documented contrast, dark and light schemes complete, HuhTheme local provided once. No fabricated values.

FINAL COVERAGE TABLE - what was read in full
97 Kotlin files, 26,645 lines, every one read end to end (not grepped). Paths are under app/src/main/java/com/example/ unless noted.

Money and data (13): MainActivity.kt, AyerError.kt, data/InsufficientCoinsException.kt, data/model/ReportReasons.kt, data/remote/BackendPlatformApi.kt, data/remote/GiftCatalogDtos.kt, data/remote/PricingDtos.kt, data/remote/SubscriptionDtos.kt, data/repository/GiftCatalogMapper.kt, ui/AyerViewModelAdmin.kt, ui/AyerViewModelTypes.kt, ui/MainScreen.kt, ui/screens/AdminPlatformQueuesTab.kt.

Screens (13): ui/screens/AgeVerificationGateScreen.kt, AgenciesCards.kt, AgenciesScreen.kt, AgenciesScreenTabs.kt, FriendsScreen.kt, LiveStreamBrowse.kt, MatchActionDeck.kt, PaidVideoBubble.kt, PrivateChatMessageBubble.kt, PrivateChatPaidMediaDialog.kt, ProfileSettingsRows.kt, UserProfileBadgesActivityCards.kt, UserProfileSettingsCards.kt.

Transport and background (9): ai/AiTranslationService.kt, data/local/AyerDatabase.kt, CallDao.kt, NotificationDao.kt, PendingWriteEntity.kt, TransactionDao.kt, UserDao.kt, fcm/AyerFirebaseMessagingService.kt, webrtc/WebRTCManager.kt.

ui/components (33): AnimatedViewerCounter, AyerSearchBar, BlurredLiveStreamsBackground, BroadcastBadgeWidget, CachedLiveStreamVideoCard, CommonComponents, ConnectingRippleAnimation, DailyMissionsCard, EarthGlobeSelector, FloatingReactionsOverlay, GiftSoundPlayer, GiftSurfaces, IncomingCallOverlay, InsufficientCoinsDialog, LanguageSelectionMenu, LiveGiftAnimationOverlay, LiveStreamEmojiPicker, LiveStreamLayout, LiveStreamModerationSheet, LiveStreamReportDialog, LiveStreamShareSheet, MembershipBadge, NotificationComponents, ProfileBoostCard, RankChip, RateUsDialog, Real3DGlobe, ShimmerEffects, SmoothDropdownMenu, StreamCategoryFilterBar, StreamCategoryMatcher, UserAvatar, UserProfileTopCornerWidget.

util (23): AccountDeletionReauth, AgePolicyUtils, AppCheckInitializer, AppCheckInterceptor, AppCopyOverrides, AppPreferencesStore, AuthExtensions, AyerInAppReviewManager, AyerNotificationManager, CrashReporter, FirestoreErrorHandler, InFlightGate, MediaImageHelper, MediaRenditionHelper, PermissionSettings, QrMatrixGenerator, SecurityUtils, SharedPreferencesAppCopyCache, StorageMediaHelper, StreamModerationSampler, VideoRenditionHelper, VoiceAudioHelper, WriteAck.

ui/text and ui/theme (6): ui/text/AppCopyText.kt, ModelCopyText.kt, UiText.kt, ui/theme/Color.kt, Theme.kt, Type.kt.

Not read, by your split (downloaded before the split and left closed): ui/components/MinimalCallOverlay.kt, ui/components/LeaderboardComponent.kt, ui/screens/CallAdminDashboardScreen.kt, all of com/example/calls/, ui/screens/MatchActiveContent*, MatchScreen, ProfileScreen, UserProfileScreen, UserProfileStatsCards. Not touched at all: docs/COVERAGE_2026-12-06.md, ui/locale/AppLanguageManager.kt. strings.xml, AndroidManifest.xml and app/build.gradle.kts were consulted as evidence only (string values, exported components, shrink settings), not audited as files.

Read outside the tranche lists, to settle a finding, and reported as such: data/model/LiveStreamRoom.kt could not be fetched (empty response, twice), so the H76 finding rests on the composable's own `.ifBlank` default and not on the DTO.

Finding totals across the audit: H25-H116, 92 findings. Nothing has been changed in the repo; everything above is read-only and reported here.

Open questions still waiting on you: H71 (who calls UserDao.addSubAgentWithBonus - needs the other reader's AyerViewModel), H41 (does calls/ acceptIncomingCallById re-validate), H53 (what UserProfileScreen passes), H69 (is WebRTCManager still on the call path). H102 and H104 are the two I would fix first from this tranche.
```
