# تجهيز المزوّدين: ما يجب عمله بالترتيب

هذا الملف هو قائمة الخطوات التي تحتاج حساباً أو قراراً منك، مرتبة بالترتيب الذي طلبته. كل بند يبدأ
بـ **«ما نحتاجه منك لفتح الكود»** حتى ترى فائدته قبل أن تبدأ. كل خطوة مأخوذة من صفحة رسمية للمزوّد،
والرابط مذكور تحتها. ما لم أتحقق منه بنفسي مكتوب صراحة أنه غير متحقق.

علامات:
- 🚫 = موقوف على قرار منك، لا يمكن تنفيذه قبل الجواب.
- ✅ = خطوات جاهزة للتنفيذ الآن.
- الرمز `[الكود]` يعني أن البند يفتح جزءاً معطّلاً في التطبيق أو الخادم.

قراران مفتوحان يوقفان خطوات في البندين 1 و2، ومسجّلان هنا فقط ولا ينتظران شيئاً آخر:
1. **حساب شخصي أم حساب مؤسسة** في Play Console (البند 1).
2. **مكان الـ bucket** في Firebase Storage وخطة Blaze (البند 2).

---

## 0. معرّف التطبيق (applicationId): قرار يجب حسمه قبل أول رفع 🚫

**القرار (6 ديسمبر، فوّضه سام ضمن «خذوها كلها للإنتاج وقرّروا»):** يبقى معرّف التطبيق
`com.aistudio.ayer.live`، و«HUH» هو الاسم المعروض فقط. **شرط واحد:** يجب أن يكون هذا نهائياً قبل
أول رفع على Play، لأن اسم الحزمة في Play دائم بعد أول نسخة وليس هناك إعادة تسمية. إن أراد سام معرّفاً
آخر فالتغيير قبل أول رفع يكلّف سطراً واحداً هنا وما يلي، وبعد الرفع لا يمكن أبداً. السبب: لا شيء منشور،
والإبقاء لا يكسر Firebase ولا OAuth ولا Play Billing الجاهزة على هذا المعرّف.


- **الخيار الأول: التغيير قبل أول رفع.** التكلفة سطر واحد: تطبيق Android جديد في Firebase مع
  `google-services.json` جديد، وتحديث عميل OAuth لبصمتي التوقيع، وتسجيل جديد في App Check
  Play Integrity، وإعادة إنشاء منتجات Play Billing (منها `huh_sub_monthly`)، وتغيير السلسلة في
  ثلاثة ملفات هنا. لا شيء منشور بعد، فلا يضيع شيء.
- **الخيار الثاني: الإبقاء على `com.aistudio.ayer.live`.** التكلفة: يبقى اسم العلامة القديم في رابط
  Play وفي كل مسار تثبيت إلى الأبد، لأن المعرّف لا يتغيّر لاحقاً.

**إن لم تفعل شيئاً،** يُنشر التطبيق باسم الحزمة `com.aistudio.ayer.live`، و«HUH» يبقى الاسم المعروض
فقط (اسم المتجر، والعناوين داخل التطبيق). هذا هو الوضع الافتراضي الصادق، وهو مقبول تماماً إن كان
اسم الحزمة لا يزعجك.

التفاصيل الكاملة لما ينكسر وما يجب إعادة إنشائه: `docs/play-internal-track.md`، قسم
«If the applicationId moves off com.aistudio.ayer.live».

---

## 1. Play Console 🚫

**ما نحتاجه منك لفتح الكود:** حساب Play Console مفعّل باسمك، ثم رفع أول نسخة على المسار الداخلي،
ثم بصمة SHA-256 لتوقيع Play (Play App Signing) لتُضاف إلى App Check. بدون الحساب لا يمكن رفع أي
نسخة، ولا إنشاء أي منتج دفع، ولا تقديم نموذج الصلاحيات.

**القرار المطلوب أولاً:** نوع الحساب.
- **شخصي:** اسمك القانوني وعنوانك (يُؤخذان من ملف Google للمدفوعات)، وقد تطلب Google هوية حكومية
  وبطاقة بنكية باسمك القانوني. الحسابات الشخصية الجديدة بعد 13 نوفمبر 2023 يجب أن تُجري اختباراً
  مغلقاً بـ 12 مختبِراً على الأقل مشتركين 14 يوماً متواصلة قبل طلب النشر العام. واسمك القانوني
  وبلدك يظهران على Google Play، والعنوان الكامل يظهر إن كان التطبيق يحقق دخلاً.
- **مؤسسة:** تحتاج رقم D-U-N-S (مجاني، قد يستغرق حتى 30 يوماً)، واسم المؤسسة وعنوانها وهاتفها
  وموقعها. يظهر رقم D-U-N-S والعنوان والهاتف على Google Play.

**الخطوات بعد القرار:**
1. افتح صفحة التسجيل من حساب Google الذي سيملك التطبيق (الرابط موجود داخل دليل Google الرسمي؛ لم
   أجد رابط تسجيل مباشر مكتوباً في الصفحة نفسها). الشرط: 18 سنة أو أكثر.
2. اقبل اتفاقية توزيع المطوّر (Developer Distribution Agreement).
3. ادفع رسم التسجيل لمرة واحدة 25 دولاراً أمريكياً ببطاقة Mastercard أو Visa أو American Express.
   Discover داخل أمريكا فقط، وVisa Electron خارجها. **البطاقات مسبقة الدفع غير مقبولة.** هذه مصروف
   منك، لست أدفعه.
4. اختر نوع الحساب (القرار أعلاه).
5. أدخل اسم المطوّر، الاسم القانوني، العنوان القانوني، بريد التواصل، هاتف التواصل، بريد المطوّر،
   وحالة التاجر حيث يُطلب. تحقّق من البريد والهاتف وبريد المطوّر برمز لمرة واحدة.
6. أكمل التحقق من الهوية عندما يعرضه Play Console (قد تُطلب هوية حكومية وبطاقة باسمك القانوني؛
   الرسم لا يُرد إن كانت البيانات غير صحيحة).
7. للحساب الشخصي فقط: تحقّق من الوصول إلى جهاز Android عبر تطبيق Play Console للهاتف قبل النشر.
8. بعد أول نسخة: Play Console ← الإعداد ← App integrity ← Play App Signing، وخذ بصمة SHA-256
   وأضفها إلى Firebase (البند 2) حتى يعمل App Check في نسخة الإصدار.

**يفتح في الكود:** رفع النسخ، المسار الداخلي، منتجات الدفع (البند 5)، نموذج الصلاحيات (البند 8)،
وبصمة Play لـ App Check.

المصادر:
- https://support.google.com/googleplay/android-developer/answer/6112435
- https://support.google.com/googleplay/android-developer/answer/13628312
- https://support.google.com/googleplay/android-developer/answer/14151465

---

## 2. Firebase: Storage + مزوّد Google + مفتاح الإدارة 🚫

**ما نحتاجه منك لفتح الكود:** تفعيل مزوّد تسجيل الدخول بجوجل، وإنشاء الـ bucket، وتنزيل مفتاح
حساب الخدمة على الخادم (لا في المحادثة ولا في الريبو). هذه الثلاثة تفتح: تسجيل الدخول، رفع الصور
والفيديو، والإشعارات، وأي عمل إداري من الخادم.

**القرار المطلوب:** Storage يحتاج خطة الدفع حسب الاستخدام **Blaze** (بطاقتك). ومكان الـ bucket:
`US-CENTRAL1` و`US-EAST1` و`US-WEST1` مشمولة بالطبقة المجانية دائماً، وغيرها يتبع تسعير Cloud
Storage. Firestore عندنا في `me-west1`، فالقريب منه أقل تأخيراً وأغلى قليلاً: القرار قرارك.

**الخطوات:**
1. ✅ Firebase Console ← Settings ← General ← بطاقة Your apps ← تطبيق Android ← أضف بصمات
   الشهادة (`SHA certificate fingerprints`). أضف الآن بصمة مفتاح التصحيح (debug keystore)، وبصمة
   مفتاح الرفع إن كان لديك. وبعد أول رفع على Play أضف بصمة **Play App Signing** من البند 1
   (Play Console ← Setup ← App integrity ← SHA-256). البصمتان مطلوبتان معاً: بصمة التصحيح
   للتجربة على جهازك، وبصمة Play للنسخة التي تُنزّل من المتجر.
   **بدون البصمة يفشل تسجيل الدخول بجوجل بصمت:** الشاشة تُفتح، والضغط على الزر لا يفعل شيئاً، ولا
   يظهر خطأ مفهوم، لأن جوجل ترفض الـ token. هذه أول شكوى تصل عن تسجيل الدخول، وسببها دائماً بصمة
   ناقصة، لا كود ناقص.
2. ✅ Firebase Console ← Security ← Authentication ← تبويب Sign-in method ← فعّل مزوّد Google ← Save.
3. ✅ من نفس البطاقة نزّل `google-services.json` وضعه في `app/google-services.json` على جهازك.
   **هذا الملف لا يُرفع للريبو أبداً** لأنه يحتوي مفتاح API والريبو عام: `.gitignore` يستثنيه،
   و`gitleaks` في الـ CI يفشل لو رُفع بالخطأ. من هذه النسخة **البناء نفسه يفشل برسالة واضحة**
   إن كان الملف غائباً (بدل أن ينجح ويخرج تطبيقاً بلا تسجيل دخول ولا دردشة ولا إشعارات).
   **في CI:** الملف محفوظ كـ repository secret باسم `GOOGLE_SERVICES_JSON`، ويُكتب إلى
   `app/google-services.json` وقت البناء. أضفه من Settings ← Secrets and variables ← Actions ←
   New repository secret. وإن لم يكن السر موجوداً يكتب الـ CI ملفاً وهمياً لمشروع
   `huh-ci-placeholder` يكفي للترجمة والاختبارات ولا يتصل بأي مشروع حقيقي.
   محلياً `scripts/ci-local.sh` يفعل الشيء نفسه، و`scripts/build-release.sh` يرفض بناء نسخة
   إصدار بدون الملف الحقيقي.
4. 🚫 Firebase Console ← Databases & Storage ← Storage ← Get started. إن طُلب، رقِّ المشروع إلى
   Blaze. اختر مكان الـ bucket. اسم الـ bucket سيكون بالشكل `PROJECT_ID.firebasestorage.app`
   (الصيغة الجديدة؛ القديمة قبل سبتمبر 2024 كانت `PROJECT_ID.appspot.com`).
5. ✅ Firebase Console ← Settings ← Service accounts ← Generate New Private Key ← Generate Key.
   خزّن الملف على الخادم فقط. الخادم يقرأه من `FIREBASE_SERVICE_ACCOUNT_FILE` (مسار الملف) أو
   `FIREBASE_SERVICE_ACCOUNT_JSON`. ممنوع في الريبو أو في أي محادثة.
   **مهم:** مفتاح سابق مرّ في محادثة يُعتبر مكشوفاً. بعد أن يعمل المفتاح الجديد، احذف القديم من
   نفس الصفحة (أو من Google Cloud Console).
6. ✅ انشر قواعد التخزين بعد إنشاء الـ bucket: `firebase deploy --only storage` (يحتاج تسجيل
   دخولك على Firebase CLI، فهو خطوة لك).
7. ✅ App Check: اربط مشروع Google Cloud في Play Console وأضف بصمة Play (البند 1). الخادم يقرأ
   `APP_CHECK_MODE` و`FIREBASE_PROJECT_NUMBER`، والافتراضي `off`.
8. للذكاء الاصطناعي: تأكد أن AI Logic مفعّل في المشروع. قائمة موديلات Firebase الحالية تضم
   `gemini-3.8-flash`.

**يفتح في الكود:** تسجيل الدخول، رفع الوسائط، الإشعارات، الصور المدفوعة، وأي استدعاء إداري.

المصادر:
- https://firebase.google.com/docs/auth/android/google-signin
- https://firebase.google.com/docs/storage/android/start
- https://firebase.google.com/docs/admin/setup
- https://firebase.google.com/docs/ai-logic/models

---

## 3. Postgres

**ما نحتاجه منك لفتح الكود:** عنوان قاعدة بيانات واحد (`DATABASE_URL`) وشهادة SSL إن كانت القاعدة
مُدارة. هذا يفتح كل مسارات الفلوس والسجلات وحالة المكالمات، لأن الخادم يخزّنها في الذاكرة فقط بدونها.

**القرار المطلوب:** قاعدة مُدارة عند مزوّد، أم حاوية Postgres داخل نفس الخادم. ملف
`deploy/docker-compose.prod.yml` يشغّل Postgres 16 داخل نفس الـ VPS (أرخص وأبسط، والنسخ الاحتياطي
مسؤوليتك)، والمزوّد المُدار يعطيك نسخاً ومراقبة مقابل سعر شهري. القرار قرارك.

**الخطوات:**
1. أنشئ القاعدة (أو استخدم الحاوية) واحفظ كلمة المرور في مدير أسرار، لا في الريبو.
2. ضع على الخادم: `DATABASE_URL`، و`PG_SSL=true` إن كانت القاعدة تتطلب TLS، و`PG_SSL_CA` بشهادة
   المزوّد (PEM أو base64 منه). لا تستخدم `PG_SSL_REJECT_UNAUTHORIZED=false` إلا إذا كان المزوّد
   لا يعطيك شهادة.
3. شغّل الترحيلات: `npm run migrate` (أو `--status` للفحص و`--plan` بدون قاعدة).
4. جدول النسخ الاحتياطي في البند 7.

**يفتح في الكود:** `[الكود]` السجل المالي (ledger)، الرصيد، الشراء، التحويلات، السحب، سجل
الإشراف، وحالة المكالمات عبر إعادة تشغيل الخادم.

المصدر داخل الريبو: `backend/src/postgresSsl.js`، `backend/scripts/migrate.mjs`،
`docs/BACKUP_AND_RESTORE.md`.

---

## 4. LiveKit و TURN

**ما نحتاجه منك لفتح الكود:** ثلاثة قيم على الخادم (`LIVEKIT_URL`، `LIVEKIT_API_KEY`،
`LIVEKIT_API_SECRET`) وعنوان ويب هوك. هذا يفتح المكالمات الصوتية والمرئية.

**القرار المطلوب:** LiveKit Cloud أم الخادم المستضاف عندك. الإنتاج اليوم على LiveKit مستضاف عندك،
والخطة كانت الانتقال إلى Cloud لاحقاً. التطبيق لا يتغير بين الحالتين.

**لو اخترت Cloud:**
1. أنشئ مشروعاً في LiveKit Cloud (لوحة التحكم). المسار الدقيق لإنشاء مشروع جديد لم أتحقّق منه من
   صفحة رسمية.
2. Settings ← Keys: أنشئ مفتاحاً. السر يظهر مرة واحدة فقط؛ انسخه فوراً. لو ضاع، احذف المفتاح
   وأنشئ غيره.
3. Settings ← Webhooks ← Create new webhook: الاسم، والرابط `https://<domain>/api/webhooks/livekit`،
   واختر مفتاح التوقيع. بعد الإنشاء يمكنك إرسال حدث تجريبي من Actions ← Send a test event.

**لو بقيت على المستضاف:** لا شيء يتغير في التطبيق. الفجوة الحالية هي TURN (شبكات تمنع UDP).
الخطوات كاملة في `docs/CALL_RELIABILITY.md`: اسم DNS لـ `turn.<domain>`، شهادة من جهة موثوقة
(الشهادة الذاتية لا تعمل)، منفذ 443 مفتوحاً، ثم التحقق من أن عميلاً على شبكة تمنع UDP يتصل
بـ `relay`.

**يفتح في الكود:** `[الكود]` المكالمات، وتسجيل المكالمات، وإشعارات المكالمات.

المصادر:
- https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/
- https://docs.livekit.io/reference/api/projects/keys/

---

## 5. Play Billing + حساب الخدمة + RTDN

**ما نحتاجه منك لفتح الكود:** منتجات الدفع منشورة ومفعّلة، ومفتاح حساب خدمة، وإشعارات RTDN تصل
للخادم. هذا يفتح الشحن الحقيقي والاشتراك، وبدونه أي شراء يُرفض.

**الخطوات:**
1. حساب الخدمة (Google Play Developer API):
   - Google Cloud Console ← أنشئ مشروعاً أو استخدم مشروع Firebase.
   - فعّل **Google Play Developer API** في المشروع.
   - أنشئ حساب خدمة (Service Accounts ← Create service account).
   - Play Console ← Users & permissions ← Invite new users، وضع بريد حساب الخدمة، وامنحه:
     *View financial data, orders, and cancellation survey responses* و
     *Manage orders and subscriptions*.
   - ضع مفتاح الحساب على الخادم في `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`.
2. المنتجات في Play Console ← Monetize with Play ← Products ← One-time products ← Create product.
   معرّفات المنتجات لا يمكن تغييرها أو إعادة استخدامها بعد الإنشاء، وتبدأ بحرف صغير أو رقم.
   المعرّفات التي يتحقق منها الكود حرفياً:
   `ayer_coins_100`، `ayer_coins_550`، `ayer_coins_1200`، `ayer_coins_3000`، `ayer_coins_7500`.
   ثم Save ثم **Activate**؛ المنتج غير المفعّل لا يظهر للتطبيق.
3. الاشتراك `huh_sub_monthly`: الخطوات في `docs/PLAY_CONSOLE_SUBSCRIPTION.md`.
4. RTDN:
   - Cloud Pub/Sub: أنشئ topic، ثم اشتراك **push** إلى
     `https://<domain>/api/billing/webhook/play-rtdn`.
   - في صلاحيات الـ topic أضف
     `google-play-developer-notifications@system.gserviceaccount.com` بدور Pub/Sub Publisher.
   - Play Console ← Monetize ← Monetization setup ← قسم Real-time developer notifications ←
     Enable real-time notifications، واكتب اسم الـ topic كاملاً بصيغة
     `projects/{project_id}/topics/{topic_name}`، ثم Send Test Message، واختر
     «Get all notifications for subscriptions and one-time products» حتى تصل إشعارات الشحن
     والاشتراك معاً، ثم Save changes.
   - **التوثيق:** اشتراك push لا يستطيع إرسال ترويسة `x-rtdn-secret` التي كان المسار يطلبها، لذلك
     أضفنا قبول توثيق Google الرسمي (OIDC) في المسار: `PLAY_RTDN_AUTH=oidc` مع
     `PLAY_RTDN_OIDC_AUDIENCE` (نفس الجمهور الذي تضبطه على الاشتراك) و`PLAY_RTDN_OIDC_EMAIL`
     (بريد حساب خدمة الدفع). الافتراضي بقي `secret` فلا يتغير شيء حتى تشغّله أنت. استخدم `either`
     أثناء الانتقال.
5. لا تنسَ: الأسعار المعروضة في التطبيق تأتي من الخادم، فأي تغيير في السعر من Play يجب أن يقابله
   تحديث في الكود.

**يفتح في الكود:** `[الكود]` الشحن، الاشتراك، الاسترداد والاسترجاع (void)، وتفعيل/إيقاف الاشتراك.

المصادر:
- https://developers.google.com/android-publisher/getting_started
- https://support.google.com/googleplay/android-developer/answer/1153481
- https://developer.android.com/google/play/billing/getting-ready
- https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions

---

## 6. الإشراف والمحتوى المسيء (CSAM)

**ما نحتاجه منك لفتح الكود:** مفتاح مزوّد إشراف واحد على الأقل، وقرار قانوني مكتوب عن واجب
الإبلاغ. المفتاح وحده يفتح فحص إطارات البث تلقائياً. أما الصور المدفوعة في المحادثات فتحتاج أيضاً إلى تشغيل `CHAT_MEDIA_MODERATION_ENABLED`، وهو مُعطَّل في هذا الإصدار: لا شيء يفحص صورة مدفوعة اليوم، ولا يفحص مقطع فيديو مدفوعاً في أي حال. القرار القانوني يحدد ما نحفظه وكم نحفظه.

**القرار المطلوب:** أي مزوّد إشراف، والالتزام القانوني. الكود يدعم ثلاثة:
`MODERATION_PROVIDER=vision_safesearch` مع `GOOGLE_VISION_API_KEY`، أو `sightengine` مع
`SIGHTENGINE_API_USER` و`SIGHTENGINE_API_SECRET`، أو `openai_moderation` مع `OPENAI_API_KEY`.
هذه تكاليف شهرية، والقرار قرارك.

**ملاحظات يجب أن تعرفها:**
- أداة Cloudflare لفحص CSAM تعمل فقط على المحتوى الذي يمر عبر ذاكرة Cloudflare المؤقتة. وسائطنا في
  Firebase Storage، فهي **لا تغطيها**. لا تعتمد عليها.
- تسجيل مزوّد خدمة إلكترونية عند NCMEC (CyberTipline) هو الطريق للإبلاغ في أمريكا؛ لكل بلد خط
  ساخن خاص (INHOPE). التسجيل نموذج بيانات شركة ومسؤول اتصال ومسؤول اتصال للشرطة ورسائل بريد.
- الكود فيه الآن مسار حالة سلامة الأطفال: بلاغ نوعه أو سببه `CHILD_SAFETY` يصبح عاجلاً، ويُسجَّل
  في السجل، ويظهر في قائمة إدارية، وتُسجَّل عليه ثلاث خطوات: إخفاء المحتوى، تدوين الأدلة، وتدوين
  مرجع الإبلاغ الخارجي. الكود **لا يبلّغ تلقائياً** ولا ينسخ أي محتوى.
- التطبيق لا يرسل السبب `CHILD_SAFETY` بعد؛ هذا تغيير تطبيق مجدول.

**يفتح في الكود:** `[الكود]` فحص البث والصور، ومسار الحالة العاجلة.

المصادر:
- https://developers.cloudflare.com/cache/reference/csam-scanning/
- https://esp.ncmec.org/registration

---

## 7. الاستضافة و TLS والمراقبة والنسخ الاحتياطي

**ما نحتاجه منك لفتح الكود:** خادم له عنوان IP واسم نطاق، ومنفذان 80 و443. هذا يفتح النشر الفعلي
والمتجر (Play يحتاج خادماً حقيقياً للدفع والإشعارات).

**الخطوات:**
1. خادم VPS ونطاق: وجّه سجل A للنطاق إلى عنوان الخادم، وافتح 80 و443.
2. انشر: `./scripts/deploy.sh root@<server-ip> <domain>`. السكربت ينسخ الريبو، يولّد الأسرار في
   `.env` على الخادم، يبني، وينتظر `https://<domain>/ready`.
3. TLS: Caddy يأخذ الشهادة تلقائياً من Let's Encrypt. لا تحتاج خطوة يدوية.
4. المراقبة: ضع `METRICS_TOKEN`، واجمع `/metrics` مع الترويسة `x-metrics-token`. قواعد التنبيه في
   `deploy/alerts/huh-alerts.yml` (تعمل مع Prometheus أو أي متوافق معه)، ودليل التعامل
   `docs/RUNBOOK.md`.
5. النسخ الاحتياطي: `deploy/backup.sh` يكتب نسخة يومية ويحتفظ 14 يوماً افتراضياً. اضبط
   `HUH_BACKUP_OFFBOX_CMD` حتى تُنسخ النسخة **خارج** الخادم (rclone أو scp). ثم نفّذ تجربة استعادة
   فعلية حسب `docs/BACKUP_AND_RESTORE.md`؛ نسخة لم تُستعد ليست نسخة.

**يفتح في الكود:** `[الكود]` كل ما يحتاج خادماً عاماً: الدفع، الإشعارات، المكالمات، والروابط
القانونية.

المصادر داخل الريبو: `deploy/Caddyfile`، `deploy/docker-compose.prod.yml`، `scripts/deploy.sh`،
`deploy/backup.sh`.

---

## 8. القانون ونماذج Play

**ما نحتاجه منك لفتح الكود:** قرارات قانونية مكتوبة (من أنت قانونياً، ومن يعالج البيانات، ومدة
الاحتفاظ)، ونماذج Play المعبأة. هذه لا تغيّر كوداً، لكنها تمنع النشر.

**الخطوات:**
1. سياسة الخصوصية: املأ الفراغات في `docs/legal/privacy-policy.template.md` (الكيان القانوني،
   تاريخ التحديث، عنوان التواصل). لا تُنشر قبل تعبئتها.
2. نموذج Data safety في Play Console ← App content (Monitor and improve ← Policy and programs ←
   App content). الأسئلة والأجوبة الجاهزة في `docs/legal/data-safety-answer-sheet.md`.
3. تصنيف المحتوى: نفس صفحة App content ← Start ← بريدك (يُستخدم لمراسلة IARC) ← الفئة ←
   الاستبيان ← راجع الملخص ← Submit.
4. إقرار الصلاحيات (Foreground service وcamera/microphone): يظهر أثناء عملية الإصدار إذا طلب
   الـ bundle صلاحيات تحتاج إقراراً. يحتاج **فيديو يوضح الوظيفة**، وتعليمات دخول لحساب تجريبي إن
   كان التطبيق يحتاج تسجيل دخول، والمراجعة قد تأخذ أسابيع. جهّز الفيديو مسبقاً.
5. حذف الحساب: صفحة الويب موجودة (`docs/legal/account-deletion-page.md`)، والمسار داخل التطبيق موجود. ضع
   الرابط في Play Console وفي السياسة.
6. حالة التاجر (Trader status): تُسأل عنها أثناء إنشاء الحساب وتظهر في مناطق مثل الاتحاد الأوروبي
   وبريطانيا.
7. سياسة 18+ وتوثيق العمر: القرار الحالي مسجّل في `docs/AGE_VERIFICATION.md` (إقرار ذاتي بتاريخ
   ميلاد، بدون مزوّد هوية). السؤال المفتوح: هل تُقبل البالغين تلقائياً أم تبقى في المراجعة.

**يفتح في الكود:** لا شيء مباشرة، لكنه شرط للنشر العام.

المصادر:
- https://support.google.com/googleplay/android-developer/answer/10787469
- https://support.google.com/googleplay/android-developer/answer/9859655
- https://support.google.com/googleplay/android-developer/answer/9214102

---

## ملخص القرارات المفتوحة

| # | القرار | أثره |
|---|--------|------|
| 1 | حساب Play شخصي أم مؤسسة | يحدد المتطلبات كلها: D-U-N-S أو اختبار 12 مختبِراً 14 يوماً |
| 2 | خطة Blaze ومكان الـ bucket | يفتح Storage؛ المكان يحدد الكلفة والتأخير |
| 3 | قاعدة مُدارة أم داخل الخادم | الكلفة مقابل النسخ والمراقبة |
| 4 | LiveKit Cloud أم المستضاف | الكلفة مقابل الصيانة وTURN |
| 5 | مزوّد الإشراف والالتزام القانوني | يفتح فحص المحتوى ومسار الإبلاغ |
| 6 | هل تُقبل البالغين تلقائياً | يحدد إن كان كل مستخدم ينتظر مراجعة يدوية |

لا شيء في هذا الملف يحتاج منك اليوم. كل ما يمكن بناؤه بدونك مبني أو مفتوح في طلب دمج.
