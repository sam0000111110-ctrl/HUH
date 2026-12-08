# HUH — CI محلي (WSL)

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

## 2) ليه مفيش self-hosted runner

CI كله على GitHub-hosted (`ubuntu-latest`) ومفيش أي متغير يشغّل الوظايف على الجهاز. السبب إن
الريبو عام: جيت هوب بينصح بعدم تشغيل self-hosted runners على ريبوهات عامة، لأن أي حد يعمل fork
ويبعت PR يقدر يعدّل ملفات الـ workflow ويشغّل كود على جهازك.

اللي بيشتغل على جهازك هو `./scripts/ci-local.sh` (القسم 1)، وده أمر انت بتشغله بنفسك قبل ما
تبعت، مش وظيفة GitHub. الفحوص اللي بتحكم على الـ PR هي بس اللي في `ci.yml` و
`call-reliability.yml`.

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
