# سجل تغييرات واجهة برمجة التطبيقات (API Changes Log)

يُسجَّل في هذا الملف كل تعديل على عقود Backend API بين الخادم وتطبيق Android مع تحديث التطبيق واختباراته بالتوازي.

---

## WP-0 — أقفال الأمان الفورية وصدق الواجهة (Feature Flags & Fail-Closed)

### نقاط النهاية والعقود الجديدة/المحدثة
1. **`GET /api/config/flags`** *(جديد — قراءة عامة)*
   - **الاستجابة (`200 OK`):**
     ```json
     {
       "payoutsEnabled": false,
       "missionRewardsEnabled": false,
       "paidMediaEnabled": false,
       "agenciesEnabled": false
     }
     ```
2. **`GET /health`، `POST /api/auth/sync`، `GET /api/wallet/summary`** *(محدثة مع توافق عكسي)*
   - أُضيف حقل `featureFlags` بالكائن نفسه (`payoutsEnabled`, `missionRewardsEnabled`, `paidMediaEnabled`, `agenciesEnabled`) إلى استجابة `200 OK`.
3. **إغلاق المسارات المالية غير المكتملة افتراضياً (`503 Service Unavailable — FEATURE_DISABLED`):**
   - `PAYOUTS_ENABLED=false` يغلق: `POST /api/payouts/request`، `GET /api/payouts`، `GET /api/admin/payouts`، `POST /api/admin/payouts/:id/review`.
   - `MISSION_REWARDS_ENABLED=false` يغلق: `POST /api/wallet/mission-reward`.
   - `AGENCIES_ENABLED=false` يغلق: `GET /api/agency/dashboard`، `POST /api/host/apply`، `POST /api/agency/sub-agents`.
   - `PAID_MEDIA_ENABLED=false` يغلق: `POST /api/wallet/gift` عند إرسال `giftId` يبدأ بـ `media_` أو `isPaidMedia=true`.
   - يظل تفعيلها محصوراً بمتغيرات البيئة الصريحة (`=true`) بعد اجتياز بوابات WP-1..WP-4.

### توافق تطبيق Android
- تمت إضافة `FeatureFlagsDto` وقراءة `GET /api/config/flags` و`featureFlags` داخل `WalletSummaryResponseDto` في `BackendPlatformApi.kt` و`AyerRepository.kt` و`AyerViewModel.kt`، مع إغلاق الواجهات المقابلة وإظهار رسالة واضحة للمستخدم عند التعطيل.

---

## WP-2 — تحصين فوترة Google Play واستردادات المشتريات (Play Billing & Voided Purchases)

### نقاط النهاية والعقود الجديدة/المحدثة
1. **`POST /api/billing/verify-play-purchase`** *(محصن ومتكرر-آمن)*
   - **الترتيب الذري:** التحقق عبر Google Play API `GET` ومطابقة `obfuscatedExternalAccountId` ← القيد الذري في دفتر الحسابات `iap_transactions` & `wallet_accounts` ← استدعاء `:acknowledge` و`:consume` لاحقاً.
   - **إعادة المحاولة لنفس المستخدم (`200 OK`):** ترجع `{ wallet, creditedCoins, alreadyCredited: true, duplicate: true }` دون إعادة إضافة النقاط أو رمي خطأ.
   - **إعادة استخدام رمز شراء لمستخدم آخر (`409 Conflict`):** `DUPLICATE_PURCHASE_TOKEN_OTHER_USER`.
   - **التحقق من الهوية المشفرة (`403 Forbidden`):** يحسب الخادم `SHA-256(uid)` بصيغة hex (64 حرفاً) ويطابقه مع `obfuscatedExternalAccountId` (يرفض `FORBIDDEN_PURCHASE_ACCOUNT_MISMATCH` عند الاختلاف و`FORBIDDEN_PURCHASE_ACCOUNT_MISSING` عند الفقدان ما لم يُسمح بـ `ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID=true`).
   - **سداد المديونية أولاً:** في حال وجود `debtCoins > 0` يخصم من النقاط المضافة أولاً بقيد `PURCHASE_DEBT_SETTLEMENT` ثم يُضاف الباقي إلى `pointsBalance` مع إرجاع `debtSettled`.
2. **`POST /api/billing/webhook/play-rtdn`** *(جديد — إشعارات Google Play RTDN)*
   - يدعم رسائل Pub/Sub المشفرة بـ Base64 ويدعم `voidedPurchaseNotification` و`oneTimeProductNotification` (`notificationType` 2 أو 12).
   - يتطلب `PLAY_RTDN_SECRET` في الإنتاج (`NODE_ENV=production`) وإلا يفشل مغلقاً (`503 RTDN_NOT_CONFIGURED`).
3. **`POST /api/admin/billing/process-voided-purchase`** *(جديد — للأدمن فقط)*
   - معالجة الاستردادات يدوياً برمز `purchaseToken` و`reason`: تسجيل `REFUND_CLAWBACK`، خصم الرصيد المتاح حتى `0` (احترام `points_balance >= 0`)، تحويل العجز إلى `debt_coins` مع إطلاق تنبيه `REFUND_CLAWBACK_DEBT` ووسم أرباح المضيف الموهوب له بـ `HOST_EARNINGS_REVIEW_FLAGGED` دون خصم صامت منه.
4. **`GET /api/wallet/summary` وحماية الإنفاق (`spend`, `gift`, `payouts`)**
   - أُضيف `debtCoins` إلى `wallet`؛ وتُرفض عمليات الإنفاق والهدايا والسحب بـ `403 ACCOUNT_HAS_DEBT` ما دام `debtCoins > 0`.

### توافق تطبيق Android
- تحديث `PlayBillingManager.kt` و`AyerViewModel.kt` لتمرير `sha256Hex(uid)` داخل `BillingFlowParams.Builder.setObfuscatedAccountId(...)`.
- تحديث `BackendWalletDto` و`VerifyPlayPurchaseResponseDto` في `BackendPlatformApi.kt` بإضافة `debtCoins` و`debtSettled` و`alreadyCredited` و`duplicate`.

---

## WP-1 — سلامة المال ومنع التلاعب بالاقتصاد (Money Safety, Ledger Holds, Escrow & Rate Alignment)

### نقاط النهاية والعقود الجديدة/المحدثة
1. **كتالوج الهدايا المرجعي في الخادم (`GET /api/wallet/gifts` و`POST /api/wallet/gift`) — (A5)**
   - **جديد `GET /api/wallet/gifts`:** يرجع كتالوج الهدايا الرسمي ومبالغه المعتمدة من الخادم (`SERVER_GIFT_CATALOG`).
   - **محدث:** حُذف `GET /api/wallet/gifts` قبل الإطلاق: لم يكن هناك تطبيق أقدم يستدعيه، وكان يعيد الأسعار بدون خصم الرتبة بينما الشحن يخصمها. الكتالوج الحالي `GET /api/gifts`.
   - **محدث `POST /api/wallet/gift`:** يتجاهل الخادم `coinsCost` القادم من العميل ما لم يطابق سعر الكتالوج؛ ويرفض `400 UNKNOWN_GIFT_ID` أو `400 GIFT_PRICE_MISMATCH`. كما يُقيَّد `POST /api/wallet/spend` بقائمة `ALLOWED_CLIENT_SPEND_ENTRY_TYPES` (`MATCH_SPEND`, `CALL_MINUTE_CHARGE`, `BOOST_PROFILE`) ويرفض `GIFT_SENT`.
2. **تقسيم العمولات وإيرادات المنصة + إعدادات الاقتصاد العالمية (A2 & R-4)**
   - **جديد `GET /api/admin/economy/config` و`PUT /api/admin/economy/config` (أدمن فقط):** إدارة نسب العمولة العالمية للمضيف والوكيل بحيث `hostCommissionPercent ∈ [10, 75]` و`agentCommissionPercent ∈ [5, 50]` و`host + agent <= 85` (بقاء `platform >= 15%`).
   - تقسيم الهدية يوزع `100%` من التكلفة بدقة عددية صحيحة (`host + agent + platform === costCoins`) وتُسجَّل حصة المنصة وإنفاق النقاط في حساب الخزينة `__platform__` (`platformRevenueCoins`) لتحقيق حفظ الكتلة في الدفتر.
3. **نظام المهام والمكافآت المجانية المحصّن (A1)**
   - **محدث `POST /api/wallet/daily-bonus` و`POST /api/wallet/mission-reward`:** يدعمان ترويسة `X-Device-Id` (مُشفَّرة بـ SHA-256) لمنع التعدد اليومي من نفس الجهاز، ويفرضان سقفاً يومياً قدره `30` عملة مجانية (`DAILY_FREE_REWARD_CAP_COINS`).
   - تقتصر المهام على المهام الموثقة من الخادم فقط (`mission_stream` بعد الانضمام لبث عبر `POST /api/streams/:id/join`، `mission_matches` بعد إتمام مطابقة، `mission_gifts` بعد إرسال هدية) وتُرفض المهام غير الموثقة (`mission_chat`, `mission_daily_login`, `daily_milestone`) بـ `400 INVALID_MISSION` أو `403 MISSION_NOT_VERIFIED`.
4. **نظام السحب المالي وتشفير الحسابات البنكية (A3 & A6)**
   - **تعديل سعر الصرف المرجعي:** `250 coins = $1.00` (`usdEquivalentCents = floor(amountCoins * 100 / 250)`؛ مثلاً `500 coins = $2.00`).
   - **لا بيانات بنكية في التطبيق:** لم يعد الخادم يخزّن رقم حساب ولا IBAN ولا اسم صاحب الحساب. الهجرة `054_retire_bank_details.sql` أفرغت الأعمدة الأربعة في `payout_requests` وأوقفت الكتابة إليها، ونُزع مسار كشف الرقم وصلاحية `PAYOUTS_IBAN_REVEAL` ومسار تغيير وجهة التحويل. تفاصيل الاستلام تُرتَّب مع الفريق خارج التطبيق، والطلب يحمل المبلغ وطريقة السحب فقط.
   - **ضوابط الصرف:** حد أقصى طلب نشط واحد لكل مستخدم (`409 ACTIVE_PAYOUT_EXISTS`)، فترة انتظار إلزامية `24` ساعة قبل الاعتماد (`409 PAYOUT_HOLD_ACTIVE`)، منع الموافقة الذاتية (`403 SELF_APPROVAL_FORBIDDEN`)، واسترداد دقيق لمحافظ `subAgentsEarningsCoins` و`hostEarningsCoins` عند الرفض.
5. **نظام الحجز المسبق والالتقاط والإفراج للمطابقة (A8 — Hold/Capture/Release)**
   - **محدث `POST /api/match/join` و`GET /api/match/poll` و`POST /api/match/leave`:** تحجز `join` الرصيد عبر `holdCoins` (`heldCoins` / `402 INSUFFICIENT_COINS`) وتُرجع `wallet` المحدث؛ عند التطابق يُنفذ `captureHold` لكلا الطرفين وإذا فشل الالتقاط يُلغى التطابق ويُفرج عن الحجز؛ وعند مغادرة الطابور أو انتهاء صلاحيته (`90s`) يُفرج عن الحجز عبر `releaseHold`.
6. **توافق تطبيق Android:**
   - إضافة `heldCoins`, `platformRevenueCoins` لـ `BackendWalletDto` و`EconomyConfigDto`/`ServerGiftDto` في `BackendPlatformApi.kt`. وأُزيلت `bankAccountHolder` و`bankName` و`ibanOrAccount` و`ibanMasked` من `CreatePayoutRequestDto` و`PayoutRequestDto`.
   - تمرير `X-Device-Id` (UUID محلي مجزأ SHA-256) في `AyerRepository.kt`، وتعديل R-4 في `AyerViewModel.kt` لاستدعاء `PUT /api/admin/economy/config`، وتحديث عرض سعر الصرف `/ 250.0` في `WalletStoreScreen.kt` و`AgenciesScreen.kt` و`AyerViewModel.kt`.

---

## WP-3 — تكافؤ PostgreSQL والبنية والترحيلات (C1, C2, C6)

### نقاط النهاية والعقود الجديدة/المحدثة
1. **`GET /health`** *(توافق عكسي — حقول تشخيصية إضافية)*
   - أُضيفت الحقول التشخيصية:
     * `callPersistenceMode`: `"postgres"` عند تفعيل `DATABASE_URL`/`pool`، أو `"json-file"` / `"memory"` محلياً.
     * `realtimeArchitecture`: دايمًا `"single-instance"` — الـ rate limits وطابور المطابقة وحالة المكالمات كلها في ذاكرة العملية، ومفيش Redis client في البناء ده. `REDIS_URL` لو متظبط بيدّي تحذير عند التشغيل بس ومش بيفعّل أي حاجة.
     * `multiInstanceSupported`: `false` — التشغيل بأكتر من نسخة (`INSTANCE_COUNT` أو `REPLICA_COUNT` أكبر من 1) بيوقف التشغيل في الإنتاج عمدًا.
2. **توحيد سلوك `PostgresLedgerStore` و`MemoryLedgerStore` (C1):**
   - إضافة عمود `users.agency_name` وإرجاع `agencyName` في `_mapUser` وتحديثه في `adminSetUserRolesAndCommission`.
   - توحيد سجلات التدقيق `audit_logs` في `reviewAgeVerification` (`REVIEW_AGE_VERIFICATION`) و`resolveModerationReport` (`RESOLVE_MODERATION_REPORT`) و`deleteUserAccount` (`ACCOUNT_DELETED` مع حذف `age_verifications` و`user_blocks` فقط دون المساس بالسجلات المالية)، مع دالة `getAuditLogs` موحدة في المخزنين.
   - توحيد حساب سقف المكافآت اليومية المجانية في `claimDailyBonus` و`claimMissionReward` بالاعتماد على `dayKey` المحسوب من ساعة الخادم المرجعية `this.now()`.
3. **الترحيلات المرقّمة وحماية الدفتر بالقاعدة (C6):**
   - إضافة `backend/migrations/001..003` ومنفّذ `backend/src/migrator.js` (`schema_migrations` مع فحص SHA-256) وسكربت `npm run migrate` (`backend/scripts/migrate.mjs`).
   - استبدال `ON DELETE CASCADE` بـ `ON DELETE RESTRICT` على الجداول المالية الخمسة (`wallet_accounts`, `ledger_holds`, `ledger_entries`, `iap_transactions`, `payout_requests`).
   - إضافة مشغّل `trg_ledger_entries_immutable` (`BEFORE UPDATE OR DELETE ON ledger_entries`) لمنع أي تعديل أو حذف في الدفتر على مستوى PostgreSQL.
4. **نقل حالة المكالمات من ملف JSON إلى PostgreSQL (C2):**
   - إضافة `backend/src/callStore.js` (`PostgresCallStore` و`MemoryCallStore`) وجدول `call_completions` لحفظ `call_governance_config` و`call_sessions` و`call_alerts` و`call_completions` في PostgreSQL عند توفر `DATABASE_URL`، مع استمرار دعم `DATA_FILE` فقط كبديل اختباري محلي عند غياب قاعدة البيانات.

### توافق تطبيق Android
- لم تتغير أي مسارات أو DTOs خاصة بتطبيق Android؛ الإضافات في `GET /health` متوافقة عكسياً بالكامل.

---

## WP-4 — بوابة العمر +18، حالة الحساب والحظر الفوري، صلاحيات RBAC الرباعية، والإشراف الآلي (B1–B4)

### نقاط النهاية والعقود الجديدة/المحدثة
1. **التحقق من العمر +18 وقفل القاصرين وجسر Firebase Auth (B1):**
   - **محدث `POST /api/age-verification/submit`:** يحسب العمر على الخادم بتقويم UTC. عند وجود عمر `< 18` سنة يرفض الخادم الطلب بـ `403 UNDERAGE_LOCKED`، ويُثبّت `underage_locked = true` و`age_verification_status = 'REJECTED_UNDERAGE'` على الحساب، كما يثبّت custom claim عبر Firebase Admin Bridge (`underageLocked: true`) ويوقف أي توثيق لاحق.
   - **منطق الاعتماد للبالغين (`>= 18`):** يعتمد الحالة `APPROVED` فوراً ما لم يُفعَّل `AGE_VERIFICATION_MANUAL_REVIEW=true`.
   - **إلزامية Auth Middleware:** عند دخول مستخدم مقفول القاصرين أو محظور أو موقوف تُرفض مسارات التطبيق بـ `403 UNDERAGE_FORBIDDEN` أو `403 ACCOUNT_BANNED` أو `403 ACCOUNT_SUSPENDED` وتُمسح جلساته النشطة.

2. **حالة الحساب والإيقاف/الحظر الفوري + إنهاء الجلسات (B2):**
   - **حقول المستخدم الجديدة:** `status` (`ACTIVE` | `SUSPENDED` | `BANNED`)، `statusReason`، `adminRole` (`NONE` | `SUPER_ADMIN` | `FINANCE_ADMIN` | `MODERATION_ADMIN` | `AGENCY_MANAGER`)، و`underageLocked`.
   - **جديد `POST /api/admin/users/:uid/status`:** للأدمن (`SUPER_ADMIN`, `MODERATION_ADMIN`) لتحديث حالة الحساب وإلغاء الرموز (`revokeRefreshTokens`) وإنهاء غرف البث والطابور والمكالمات النشطة فوراً، مع تسجيل تدقيق `UPDATE_USER_STATUS` ومنع تعديل المستخدم لنفسه أو تخفيض آخر `SUPER_ADMIN`.

3. **نظام الصلاحيات الرباعي RBAC وتحمل هوية المنفّذ (B2):**
   - **تحصين ترويسة `x-admin-key`:** يُلزم إرسال التوكن التعريفي `Authorization: Bearer <token>` أو `x-admin-actor-uid` في الإنتاج (`NODE_ENV=production` أو `ADMIN_ACTOR_REQUIRED=true`) لمنع الانتحال الصامت؛ ولا يقبل الترويسة السرية وحدها كهوية أدمن مجهولة.
   - **مصفوفة الصلاحيات:**
     * `SUPER_ADMIN`: صلاحية كاملة بما فيها تعيين أدوار الأدمن وتعديل `PUT /api/admin/economy/config`.
     * `FINANCE_ADMIN`: مراجعة السحوبات (`GET/POST /api/admin/payouts*`)، قراءة إعدادات الاقتصاد، وإدارة المكالمات ومراقبتها.
     * `MODERATION_ADMIN`: مراجعة طلبات +18 والبلاغات وعينات الإشراف الآلي، إدارة `status`، والإيقاف الطارئ للبث. وقدرته على تعداد البثوث المباشرة (`GET /api/admin/live-hosts`) ليست صلاحية زائدة: المسار يطلب `STREAM_TERMINATE` نفسها (`backend/src/routes/adminRoutes.js:76`)، فتعداد ما يستطيع إنهاءه جزء من القدرة نفسها لا سلطة إضافية. وقدرته على تعداد البثوث المباشرة (`GET /api/admin/live-hosts`) ليست صلاحية زائدة: المسار يطلب `STREAM_TERMINATE` نفسها (`backend/src/routes/adminRoutes.js:76`)، فتعداد ما يستطيع إنهاءه جزء من القدرة نفسها لا سلطة إضافية.
     * `AGENCY_MANAGER`: مراجعة طلبات المضيفين وإدارة رتب الوكلاء/المضيفين.
   - **جديد `GET /api/admin/host-applications`** و**`POST /api/admin/host-applications/:uid/review`**: طابور مراجعة طلبات المضيفين مع اعتماد نسبة عمولة المضيف أو الرفض وإرسال الإشعارات والتدقيق.
   - **جديد `GET /api/admin/audit-logs`**: استعراض أحدث سجلات التدقيق لدورين فقط - `SUPER_ADMIN` و`FINANCE_ADMIN` عبر صلاحية `AUDIT_LOGS_READ`؛ بقية الأدوار تُرفض.
   - **محدث `POST /api/admin/users/:uid/roles`:** يقبل `adminRole` ضمن القيم الأربع (`SUPER_ADMIN` حصراً) مع حماية آخر `SUPER_ADMIN` (`409 LAST_SUPER_ADMIN_PROTECTED`).
   - **محدث `POST /api/admin/users/:uid/roles` (حالة الحساب قبل التعديل):** صف التدقيق `ADMIN_UPDATE_USER_ROLES` يحمل الآن `details.previous` إلى جانب القيم بعد الكتابة، وهو لقطة من سبعة حقول (`isAgent`, `isHost`, `isAdmin`, `adminRole`, `agentCommissionPercent`, `hostCommissionPercent`, `agencyName`) تُقرأ قبل التعديل، في المخزنين معاً. بهذا يفرّق الصف نفسه بين ترقية وتخفيض؛ قبل التعديل كان الصف يحمل الحالة بعد الكتابة فقط فكانت الترقية والتخفيض بالشكل ذاته. الحقول السبعة موجودة أصلاً في الصف بعد الكتابة، والقراءة تبقى محصورة بحاملي `AUDIT_LOGS_READ`.

4. **الإشراف الآلي بالعينات وسقف التكلفة اليومي والإيقاف الطارئ (B3 & B4):**
   - **جديد `POST /api/moderation/samples`:** استقبال إطار مصنّف من العميل (`sampleType` = `STREAM_FRAME` مع `streamId`، أو `CHAT_TEXT` نصّي بلا بث)، وتطبيق سقف التكلفة والكمية اليومي (`MODERATION_DAILY_MAX_SAMPLES=3300` و`MODERATION_DAILY_BUDGET_USD=5`) وفحص المزود الاختياري (`Google Vision SafeSearch` / `Sightengine` / `OpenAI Moderation` أو `heuristic_local` عندما يكون مفتاح المزود غير مضبوط)، مع تصعيد الآثار المخالفة تلقائياً إلى طابور المراجعة وتنبيه الإشراف.
   - **محدث `POST /api/moderation/samples` (فاصل العينات وحصة كل حساب):** الخادم يفرض فاصل أخذ العينات لكل بث (`MODERATION_SAMPLE_INTERVAL_SEC`، 45 ثانية افتراضياً): إطار لنفس `streamId` داخل الفاصل يُجاب عليه بآخر حكم (`200` مع `cached: true`) ولا يصل إلى المزود. ولكل حساب حصته اليومية من العينات (`MODERATION_DAILY_MAX_SAMPLES_PER_ACCOUNT`، 200 افتراضياً) إلى جانب السقف العام، فلا يستطيع حساب واحد استهلاك ميزانية اليوم كلها؛ وتجاوزها يعيد `PENDING_MANUAL_REVIEW` مع `fallbackReason=ACCOUNT_MODERATION_SAMPLE_CAP_REACHED`. والعينة تُحتسب تغطيةً (`countedAsCoverage`) فقط عندما يعيد المزود تحليلاً فعلياً: العينة الفارغة أو البديلة لا تُستهلك من الميزانية ولا تُلغي تنبيه البث غير المراقَب. ومزوّد `heuristic_local` (لا يوجد مفتاح مزوّد) لا يُحتسب تغطيةً، ويُعاد مع العينة `coverageReason` بأحد القيم `budget_cap` / `account_cap` / `provider_error` / `no_payload` / `unverified_key_unset`، ويُدرج السبب في `GET /api/admin/streams/moderation` وفي تقرير البث غير المراقَب (`coverageReason` و`framesReceived`) ليفرّق بين نشر بلا مفتاح مزوّد وبين بث لا يرسل إطارات. وعند الإقلاع يطبع الخادم تحذيراً صريحاً عندما لا يوجد مفتاح مزوّد.
   - **محدث `POST /api/moderation/samples` (حدود الصورة):** `imageUrl` من جسم الطلب يجب أن يشير إلى ملف داخل مساحة تخزين التطبيق نفسها (صيغة Firebase download أو صيغة GCS الموقّعة)، وإلا يُرفض بـ `400 IMAGE_URL_NOT_ALLOWED`؛ و`imageBase64` يجب أن يكون ترميز base64 صالحاً لصورة JPEG/PNG/WebP ضمن `MODERATION_SAMPLE_MAX_IMAGE_BYTES` (1 ميجابايت افتراضياً)، وإلا يُرفض بـ `400 INVALID_IMAGE_PAYLOAD`. الفحص يسبق استدعاء المزود ولا يستهلك أي عينة. الإصلاح النهائي - إطار يُلتقط على الخادم عبر LiveKit egress - متابعة مسمّاة ولم تُبنَ بعد.
   - **محدث `POST /api/moderation/samples` (نوع العينة):** `sampleType` مقبول من قائمتين فقط: `STREAM_FRAME` (يتطلب `streamId` لبث يكون المستخدم مضيفه أو مشاهداً محسوباً فيه، وإلا `403 NOT_IN_STREAM`) و`CHAT_TEXT`. أي نوع آخر يُرفض بـ `400 SAMPLE_TYPE_NOT_ALLOWED` ويُعاد النوع المرفوض في `sampleType`، ولا يُحوَّل إلى `STREAM_FRAME`؛ وعينة إطار بلا بث تُرفض بـ `400 SAMPLE_STREAM_REQUIRED` قبل أي فحص أو استهلاك للميزانية. `CHAT_MEDIA` يُسجَّل فقط من مسار رفع صورة المحادثة الذي يكتب معرّفات المحادثة والرسالة التي تحتاجها مراجعته، و`EMERGENCY_STOP` من مسار الإيقاف الطارئ.
   - **جديد `GET /api/admin/moderation/samples`** و**`POST /api/admin/moderation/samples/:sampleId/review`**: مراجعة العينات بالقرار (`APPROVED` لوسمها `REVIEWED_APPROVED` أو `CONFIRMED` لوسمها `REVIEWED_CONFIRMED` وإيقاف البث المرتبط فوراً).
   - **محدث `POST /api/admin/moderation/samples/:sampleId/review` (قرار `CONFIRMED` على صورة محادثة مدفوعة):** إزالة الصورة تحدث دائماً، أما استرداد المشترين فيحتاج أيضاً صلاحية `PAYOUTS_REVIEW`. بدونها يُعاد `200` مع `refundSkipped: 'PAYOUTS_REVIEW_REQUIRED'` و`refundPreview` (عدد المشترين وإجمالي النقاط التي كان سيُعاد بها المال) داخل نفس الاستجابة، لا في السجل فقط.
   - **جديد `GET /api/admin/paid-media/refund-preview?messageId=&sellerUid=`** (صلاحية `PAYOUTS_REVIEW`): قراءة فقط في المخزنين - لا قيد ولا تغيير حالة ولا مفتاح تكرار - تُرجع ما سيدفعه تأكيد المخالفة الآن (`wouldRefundBuyers`, `wouldRefundCoins`, `alreadyRefundedBuyers`, `alreadyRefundedCoins`، ولكل مشترٍ `paidCoins`). القراءة مرتين تعطي نفس الجواب، وما بين القراءة والاسترداد قد يختلف: المعاينة تقول ما سيُسترد الآن، وليست وعداً بمبلغ.
   - **محدث `POST /api/admin/moderation/samples/:sampleId/review` (سجل الاسترداد المؤجل):** حين لا يُدفع الاسترداد (صلاحية ناقصة أو المفتاح مطفأ) يُكتب الآن صف `PENDING` واحد لكل مشتري في طابور `media_refund_requests` الموجود، بحقول: `messageId`, `buyerUid`, `sellerUid`, `coins` (ما دفعه المشتري), `paidAtMs` (وقت الشراء), `status: PENDING`, `note` (سبب التأجيل), `reviewerUid: null`. يظهر في `GET /api/admin/paid-media/refunds?status=PENDING`، والموافقة عليه تدفع عبر `POST /api/admin/paid-media/refunds/decide` كأي طلب آخر. والاستجابة تحمل `refundQueued` ومعرّفات الصفوف المكتوبة. لا تكرار: فهرس فريد جزئي على (message_id, buyer_uid) حيث `status = 'PENDING'`.
   - **محدث `POST /api/admin/moderation/samples/:sampleId/review` (مفتاح الإيقاف):** مع `PAID_MEDIA_TAKEDOWN_REFUND_ENABLED` مطفأ لا يُسترد أي مبلغ تلقائياً في مسارات الإزالة (takedown)؛ أما استرداد فشل التسليم فيُدفع كما هو لأن المشتري دفع ولم يحصل على شيء؛ تأكيد المخالفة يزيل الصورة ويُعيد `200` مع `refundSkipped: 'PAID_MEDIA_REFUND_DISABLED'` و`refundPreview`. وعند تشغيل المفتاح يبقى شرط `PAYOUTS_REVIEW` قائماً (`refundSkipped: 'PAYOUTS_REVIEW_REQUIRED'`).
   - **جديد `POST /api/streams/:id/emergency-stop`:** زر إيقاف طارئ فوري للبث متاح للمضيف أو لـ `MODERATION_ADMIN`/`SUPER_ADMIN` مع تقييد البلاغات والتدقيق الفوري (`EMERGENCY_STOP_STREAM`).

5. **تحديث قواعد Firestore:**
   - تحديث `firestore.rules` لحماية الحقول الحساسة (`status`, `statusReason`, `adminRole`, `underageLocked`, `ageVerified`) ومنع تعديلها أو تخطي الحظر من جهة العميل مباشرة.

6. **نصوص التطبيق (app copy):**
   - **محدث `PUT /api/admin/copy`:** الدفعة كلها في معاملة واحدة (بناء الجدول الجديد ثم تبديله في متجر الذاكرة، و`BEGIN/COMMIT/ROLLBACK` في PostgreSQL)، فأي فشل في منتصف الدفعة لا يترك الجدول نصف محدَّث.
   - **جديد `GET /api/admin/copy/history`:** سجل تغييرات النصوص - المفتاح، اللغة، الإجراء (`UPSERT`/`DELETE`)، النص القديم، النص الجديد، المنفّذ، الوقت - خلف صلاحية `AUDIT_LOGS_READ`، مع `?key=` و`?lang=` و`?limit=` (حتى 200). كل كتابة وكل حذف يكتبان صفاً في نفس المعاملة.
   - **`GET /api/config/copy`:** لغة غير مدعومة تُرجع `200` بجدول فارغ (فيرجع التطبيق لنصوصه المضمّنة) بدل `400`، بينما الكتابة بلغة غير مدعومة تبقى `400 UNSUPPORTED_LANG`.
   - **ETag:** `version` أصبح SHA-256 مقطوعاً إلى 128 بت بدل هاش 31 بسعة 32 بت، فلا يمكن لجدولين مختلفين أن يتشاركا نفس الـ ETag الذي يعتمد عليه العميل في التخزين المؤقت.

### توافق تطبيق Android
- ترقية قاعدة بيانات Room (`AyerDatabase` الإصدار 10 → 11 عبر `MIGRATION_10_11`) وتحديث `UserProfile` و`UserDao`.
- إضافة نقاط النهاية وDTOs الجديدة في `BackendPlatformApi.kt` (`AuditLogItemDto`، `ModerationSampleDto`، `UpdateUserStatusResponseDto`، إلخ) ومعالجة أخطاء الحظر والقفل الفوري (`UNDERAGE_LOCKED`, `ACCOUNT_BANNED`, `ACCOUNT_SUSPENDED`) داخل `AyerRepository.kt` وحفظ الحالة فوراً لغلق الجلسة في `MainActivity.kt` و`AgeVerificationGateScreen.kt`.
- تحديث `AdminPlatformQueuesTab.kt` و`CallAdminDashboardScreen.kt` و`AgenciesScreen.kt` و`AyerViewModel.kt` لتطبيق مصفوفة الأدوار الأربعة وإظهار طوابير المضيفين والإشراف الآلي وسجل التدقيق وإدارة الحظر وتعيين الرتب الإدارية لـ `SUPER_ADMIN` فقط.
- إضافة زر وتأكيد الإيقاف الطارئ الفوري للبث (`stream_emergency_stop_button`) في `LiveStreamScreen.kt`.


## إعادة الطلب الذي نجح: قبول صداقة ومكالمة (Friends accept & Call initiate)

### نقاط النهاية والعقود المحدثة
1. **`POST /api/friends/accept`** *(محدث — التكرار آمن)*
   - **قبول صداقة مقبولة بالفعل:** الاستجابة `200 OK` بالشكل `{ "ok": true, "targetUid": "...", "duplicate": true, "status": "ACCEPTED" }` (`backend/src/routes/friends.js:112-114`)، ولا يُكتب أي شيء ولا تتغير أي علاقة. هذا ما يراه المستخدم: قبول نجح مرة وضاعت استجابته لم يعد يُقرأ بعدها كفشل.
   - **طلب لم يُرسَل قط، أو حالة ليست قبولاً في الطريق:** تبقى `409 Conflict` مع `FRIEND_REQUEST_NOT_FOUND`.
2. **`POST /api/calls/initiate`** *(محدث — التكرار آمن)*
   - **إعادة البدء لنفس المستقبل والمكالمة الأولى ما زالت `DIALING`:** الاستجابة `200 OK` بنفس شكل البدء الأول: `call.callId` نفسه، و`duplicate: true`، و`token` جديد صالح للانضمام، مع `livekitUrl` و`maxDurationSeconds` (`backend/src/callEngine.js:907-928` (the method that answers a repeat), `backend/src/callEngine.js:921-928` (the object it returns, `duplicate: true` at `:905`)). لا رنين ثانٍ ولا إشعار مكرر ولا خصم ولا صف مكالمة جديد.
   - **ما يفعله الطلب المكرر:** يُعيد إرسال إشعار المكالمة بنفس مفتاح الطيّ (`call_<callId>`) الذي يستخدمه إعادة الرنين، فلا يرنّ الجهاز مرتين؛ ويكتب صف المكالمة إن لم يكن الطلب الأول قد وصل إلى كتابته. ولا يخصم ولا يستهلك التوكن المُهيَّأ مسبقاً ولا يفتح صف تتبع ثانياً.
   - **حدّ المعدل:** المسار المكرر لا يمرّ بحدّ المعدل الخاص بكل مستخدم، فالطلب المكرر يصكّ رمز LiveKit جديداً بمعدّل محدّد الطلبات لكل IP. رموز فقط: لا مكالمة جديدة ولا خصم ولا صف.
   - **مستقبل مختلف أثناء وجود مكالمة شغّالة:** تبقى `409 Conflict` مع `CALL_ALREADY_IN_PROGRESS` كما هي.

### توافق تطبيق Android
- لا تغيير مطلوب في التطبيق: `FriendActionResponseDto` يقرأ `ok` فقط ويتجاهل `duplicate` و`status`، و`CallGovernanceManager.initiateCall` يبني المكالمة من `body.call.*` مع `livekitUrl` و`token`، وكلها موجودة في استجابة التكرار. الفرق الذي يراه المستخدم: بدل رسالة «عندك مكالمة شغّالة بالفعل» على مكالمة هو نفسه بدأها، تُفتح المكالمة نفسها.

## قراءة استرداد المحتوى المدفوع بعد إعادة تشغيل التطبيق (Paid-media recovery read)

### نقاط النهاية والعقود الجديدة
1. **`GET /api/paid-media/recovery`** *(جديد — قراءة فقط، لا يخصم ولا يسترد)*
   - **الاستجابة (`200 OK`):**
     ```json
     {
       "count": 1,
       "purchases": [
         { "chatId": "buyerUid_sellerUid", "messageId": "msg_1", "undeliveredCoins": 25, "refunded": false }
       ]
     }
     ```
   - **المعنى:** كل شراء محتوى مدفوع مسجّل للمستخدم نفسه، مأخوذ من صفوف الخصم في الدفتر التي تحمل بيانات الاسترداد (`metadata.mediaRecovery`)، ومجمّعاً لكل رسالة.
   - **`undeliveredCoins = 0` مع `refunded = false`:** المحتوى وصل، فلا شيء مستحق.
   - **`refunded = true`:** المال رجع بالفعل (استرداد أو إزالة إدارية)، ولا يجوز للتطبيق أن يعرض الطلب مرة أخرى.
   - **غياب الشراء من الاستجابة:** الخادم لم يستطع قراءة حالته؛ التطبيق يُبقي ما يحتفظ به محلياً ولا يعتبر الغياب تسوية.
   - **النطاق:** صفوف المستخدم صاحب الطلب فقط (`uid = user.uid`) في المخزنين، فلا يظهر شراء مشترٍ آخر.
   - **الحد الأقصى:** 50 عملية شراء (الأحدث أولاً).
   - **العلم:** `PAID_MEDIA_ENABLED=false` يغلق المسار بـ `503 FEATURE_DISABLED` مثل مسار الاسترداد.
   - **ما لم يتغير:** `POST /api/paid-media/refund` كما هو، والخادم وحده يقرر الدفع.

### توافق تطبيق Android
- `PaidMediaRecoveryPurchaseDto` و`PaidMediaRecoveryResponseDto` و`getPaidMediaRecovery` في `BackendPlatformApi.kt`، و`paidMediaChargedPurchases()` في `AyerRepository.kt`، و`seedPaidMediaChargedFromServer()` في `AyerViewModel.kt` الذي يُستدعى عند فتح كل محادثة خاصة: يضيف ما يقول الخادم إنه مستحق، ويحذف ما يقول إنه سُوّي، ويترك ما لم يجب عنه. زر الاسترداد في الفقاعة نفسه لم يتغير.
