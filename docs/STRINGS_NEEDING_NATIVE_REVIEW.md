# Strings an agent wrote, that need a native review before release

Every key below was written by an agent in this wave and translated by an agent into every shipped
locale. They compile, they satisfy the missing-translation lint rule, and they say what the code
needs them to say - but nobody who speaks the language has read them. A native speaker should review
each one, Arabic included, before the next release.

| Key | Where it appears | Locales written by an agent | Arabic (default) |
| --- | --- | --- | --- |
| `report_submit_failed` | Live-stream report dialog, when the server did not accept the report | de, en, es, fr, hi, in, pt, ru, tr | لم يُرسل البلاغ. تحقق من الاتصال وحاول مرة أخرى. |
| `share_link_unavailable` | Live-stream share sheet, when the server has issued no link for the stream | de, en, es, fr, hi, in, pt, ru, tr | لا يتوفر رابط لهذا البث بعد. يمكنك مشاركته داخل التطبيق فقط. |
| `nm_mission_ready_text_no_amount` | Daily-mission notification body, when the push carried no coin amount | de, en, es, fr, hi, in, pt, ru, tr | أكملت %1$s بنجاح! اضغط لاستلام مكافأتك 💎 |
| `nm_mission_ready_big_no_amount` | Same notification, expanded body | de, en, es, fr, hi, in, pt, ru, tr | أكملت %1$s بنجاح! اضغط لاستلام مكافأة المهمة اليومية ورصيد فوري في محفظتك. |
| `pchat_delivery_failed` | Private chat, in the seller's own bubble for a paid file the backend recorded as not delivered | de, en, es, fr, hi, in, pt, ru, tr | تعذّر إيصال هذا الملف. |
| `agent_transfer_*` (30 keys) | The agent transfer sheet: recipient, amount, note, the free-coin line, the gift list, the confirmations, and the server refusal codes | de, en, es, fr, hi, in, pt, ru, tr | تحويل عملات أو هدايا (and the rest) |
| `badge_agent` | Profile identity header and private chat header, the chip beside the name | de, en, es, fr, hi, in, pt, ru, tr | وكيل |
| `vm_subagent_invite_saved` | Agency screen, the notice after an invite is created for a contact that belongs to no verified account, so nothing was sent and the invite waits for them at sign-up | de, en, es, fr, hi, in, pt, ru, tr | تم حفظ الدعوة، وستظهر لـ %1$s عند الانضمام. |
| `vm_action_in_progress_wait` | Gift sheet and live stream, when a second tap arrives while the first gift is still being sent | de, en, es, fr, hi, in, pt, ru, tr | في طلب لسه شغّال. استنى لما يخلص وجرب تاني. |
| `up_analytics_sharing` | Profile, the privacy card: the title of the switch that lets the person turn product analytics off | de, en, es, fr, hi, in, pt, ru, tr | مشاركة بيانات الاستخدام لتحسين التطبيق |
| `up_analytics_sharing_desc` | The line under that switch: what is never sent, and that turning it off stops it immediately | de, en, es, fr, hi, in, pt, ru, tr | نرى أي الميزات تعمل وأيها لا تعمل. لا نرسل رسائلك ولا اسمك ولا رقم هاتفك أبداً، وإيقاف هذا المفتاح يوقف الإرسال فوراً |

Scope: only the keys added by the client fixers during this wave. Any string another fixer adds
belongs in this table, marked the same way, rather than shipping as if a speaker had written it.

## What a new string has to pass before it counts as done

Lint is not the resource compiler, and they fail at different stages:

- A key that exists in `values/strings.xml` but not in a locale fails `lintDebug` with `MissingTranslation`.
- An unescaped apostrophe in any locale fails `mergeDebugResources`, in a later job, with `Failed to flatten XML for resource '<key>' with error: Invalid unicode escape sequence in string`.

Both French strings added in this wave hit the second one on `n'a`, `n'est` and `l'application`. Escape every apostrophe in a translated value (`\'`), and treat the unit-test job as the check that matters, not lint alone.
