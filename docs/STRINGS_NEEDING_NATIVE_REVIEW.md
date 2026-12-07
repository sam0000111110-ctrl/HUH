# Strings an agent wrote, that need a native review before release

Every key below was written by an agent in this wave and translated by an agent into every shipped
locale. They compile, they satisfy the missing-translation lint rule, and they say what the code
needs them to say - but nobody who speaks the language has read them. A native speaker should review
each one, Arabic included, before the next release.

| Key | Where it appears | Locales written by an agent | Arabic (default) |
| --- | --- | --- | --- |
| `report_submit_failed` | Live-stream report dialog, when the server did not accept the report | de, en, es, fr, hi, in, pt, ru, tr | لم يُرسل البلاغ. تحقق من الاتصال وحاول مرة أخرى. |
| `share_link_unavailable` | Live-stream share sheet, when the server has issued no link for the stream | de, en, es, fr, hi, in, pt, ru, tr | لا يتوفر رابط لهذا البث بعد. يمكنك مشاركته داخل التطبيق فقط. |

Scope: only the keys added by the client fixers during this wave. Any string another fixer adds
belongs in this table, marked the same way, rather than shipping as if a speaker had written it.
