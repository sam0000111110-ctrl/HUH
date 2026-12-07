# HUH — CI محلي + Self-Hosted Runner (WSL)

كل الأوامر دي بتتنفذ في نافذة *WSL* بس. الريبو بيعيش جوه WSL نفسه في `~/HUH`
(أسرع بكتير في البناء من /mnt/c وبيريح قرص C). سحبة نضيفة أول مرة:

```bash
cd ~ && git clone https://github.com/sam0000111110-ctrl/HUH.git HUH && cd HUH
```

## 1) البايبلاين المحلي (أمر واحد، يشتغل حتى أوفلاين بعد أول build)

```bash
./scripts/ci-local.sh
```

بيشغل نفس فحوص GitHub الأربعة بالظبط جوه كونتينر Docker معزول:
1. تستات الباكند + npm audit
2. تستات قواعد Firestore على الإيميوليتور
3. تستات الأندرويد + بناء release بدون توقيع
4. فحص الأسرار gitleaks على الكوميتات الجديدة
ثم بناء صورة Docker للباكند (زي خطوة CI).

العزل عن أي مشروع تاني على الجهاز: شبكة Docker خاصة (huh-ci-net)، كاش Gradle
و npm في volumes مسمّاة (huh-ci-gradle, huh-ci-npm)، حدود 4 أنوية و 8GB رام،
ومفيش أي تثبيت على الويندوز أو WSL نفسه.

## 2) الـ Self-Hosted Runner (وظايف GitHub تشتغل على جهازك)

### خطوة مرة واحدة على موقع GitHub (مش ترمينال)
1. اعمل Fine-grained PAT: صورتك ← Settings ← Developer settings ← Personal
   access tokens ← Fine-grained tokens ← Generate new token
   - Repository access: Only select repositories ← sam0000111110-ctrl/HUH
   - Permissions ← Repository permissions ← Administration: Read and write
2. فعّل حماية الـ PRs الخارجية: صفحة الريبو ← Settings ← Actions ← General ←
   "Fork pull request workflows from outside collaborators" ← اختار
   "Require approval for all external contributors" ← Save

### أوامر WSL (بالترتيب)
```bash
cd ~/HUH && git pull origin main
cp runner/.env.example runner/.env
nano runner/.env        # الصق التوكن مكان paste_your_token_here واحفظ (Ctrl+O ثم Enter ثم Ctrl+X)
docker compose -f runner/docker-compose.runner.yml up -d --build
docker logs -f huh-ci-runner   # استنى سطر "Listening for Jobs" ثم اخرج بـ Ctrl+C
```

بعدها: صفحة الريبو ← Settings ← Secrets and variables ← Actions ← Variables ←
عدّل `HUH_USE_LOCAL_RUNNER` وخليه `1`. من اللحظة دي كل CI بيشتغل على جهازك
لما يكون الجهاز والكونتينر شغالين، وأي manual "Run workflow" بيفضل على
جيت هوب.

### إيقاف الـ runner
```bash
docker compose -f runner/docker-compose.runner.yml down
```

## ملاحظات
- الـ runner ephemeral: كل job بيشتغل في كونتينر جديد نظيف وبيتمسح تسجيله بعدها.
- لو الجهاز مقفول، وظايف GitHub بتستنى في الطابور لحد ما الجهاز والـ runner يرجعوا (~٢٤ ساعة).
- الكونتينر مفيهوش وصول للهوست: مفيش mounts لأي فولدر من جهازك، مفيش docker socket، capabilities متشالة، وحدود للمعالج والرام.
- خطوة "Docker build" في job الباكند بتتخطى على الـ runner المحلي (مفيش docker جوه الكونتينر عمدًا) وبتفضل شغالة على جيت هوب — ومحليًا بتنفذها `./scripts/ci-local.sh` على Docker بتاع WSL.
- الـ runner بيعيش جنب الباكند المحلي وقاعدة البيانات (huh-local-backend و huh-local-db) من غير تعارض: مشروع compose مختلف (huh-ci)، شبكة منفصلة (huh-ci-net)، ومفيش أي بورتات مشتركة.
- توقيع الـ release يفضل محلي زي ما هو (keystore read-only mount، الباسورد يتكتب وقت البناء) — منفصل عن الـ runner ده.

## تحذير أمني: الريبو عام (public)

جيت هوب بينصح بعدم تشغيل self-hosted runners على ريبوهات عامة: أي حد يعمل fork
ويبعت PR يقدر يعدّل ملفات الـ workflow ويشغّل كود على جهازك. عشان كده في
حمايتين متطبقين:

**1) توجيه الوظايف في `.github/workflows/ci.yml`**
الوظيفة تروح للـ runner المحلي بس لو **كل** الشروط دي متحققة:

- المتغير `HUH_USE_LOCAL_RUNNER` قيمته `1`
- مش manual "Run workflow"
- اللي شغّلها مش `dependabot[bot]` (PRs التبعيات بتنفّذ كود من بره)
- لو الحدث PR: الفرع جاي من نفس الريبو (head repo == this repo)، يعني مفيش fork

أي حالة تانية — وأي PR من fork — بتشتغل على GitHub-hosted (`ubuntu-latest`).

**2) إعدادات الريبو**
Settings ← Actions ← General ← "Fork pull request workflows from outside
collaborators" ← "Require approval for all external contributors". وصلاحية
توكن الـ workflow على `read` بس، ومفيش صلاحية approve للـ PRs من التوكن.

لو الريبو رجع private في يوم، الشرط الرابع (head repo) بيفضل مفيد كحماية زيادة.

## 3) ترتيب التشغيل (Windows PowerShell + WSL) والرجوع لـ GitHub تلقائيا

التوكن بتعمله انت بنفسك وبتكتبه في الملف على جهازك بس. ما تبعتوش في أي شات ولا تحطه في الريبو.
- Fine-grained PAT على ريبو `sam0000111110-ctrl/HUH` فقط (مش اللي فيه مشروع تاني، ومش inconnect)، صلاحية Administration: Read and write، مدة انتهاء 30 يوم.
- لو أي توكن اتبعت في شات، اعتبره اتسرب: امسحه من GitHub واعمل واحد جديد.

1. PowerShell: `wsl` (يفتح WSL)
2. WSL: `cd ~/HUH && git pull origin main`
3. WSL: `cp runner/.env.example runner/.env && nano runner/.env` (الصق التوكن، احفظ)
4. WSL: `docker compose -f runner/docker-compose.runner.yml up -d --build` ثم `docker logs -f huh-ci-runner` لحد "Listening for Jobs"
5. على GitHub: Settings، Actions، General، "Fork pull request workflows from outside collaborators" = Require approval for all external contributors
6. على GitHub: Settings، Secrets and variables، Actions، Variables: `HUH_USE_LOCAL_RUNNER` = `1`

للرجوع لـ GitHub فورا: غيّر `HUH_USE_LOCAL_RUNNER` لـ `0` (وبعدها `docker compose -f runner/docker-compose.runner.yml down` لو عايز توقف الكونتينر).

لو الجهاز اتقفل والمتغير `1`: الـ workflow اسمه `CI fallback` بيشتغل على GitHub كل 10 دقايق، ولو لقى job مستني الـ runner أكتر من 10 دقايق بيلغي الـ run ويشغّل نفس الـ CI على GitHub، فـ "CI gate" بيطلع نتيجته على نفس الـ commit. ده اتكتب لكن لسه ما اتجربش فعليا.

العزل: الكونتينر مالوش أي mount (لا oozox ولا classify-app ولا keystore ولا docker socket)، الـ PRs من fork وDependabot وأي تشغيل يدوي بتروح GitHub دايما.

## قبل ما تقرا "no checks yet" على إنه "مستني"

GitHub مابيعملش run لحدث `pull_request` لو ما قدرش يبني merge ref للـ PR، وده بيحصل لما
يكون فيه تعارض مع `main`. النتيجة إن PR متعارض بيبان بالظبط زي PR لسه مابدأش: صفر runs،
صفر check runs، ومفيش أي رسالة خطأ في أي مكان.

فاسأل الـ API عن `mergeable` الأول:

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  https://api.github.com/repos/sam0000111110-ctrl/HUH/pulls/<number> \
  | jq '{mergeable, mergeable_state, draft}'
```

`mergeable: false` مع `mergeable_state: dirty` يعني تعارض: اعتبرها حمراء من غير ما تنتظر
لوج، واعمل rebase على `main` قبل أي حاجة تانية. ملاحظة تانية من نفس النوع: commit فاضي
(`--allow-empty`) مش بيشغّل run، فلو عايز تشغّل الفحوص على branch موجود استخدم
`workflow_dispatch` على الـ ref بتاعه.
