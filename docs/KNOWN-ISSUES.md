# Known issues

Where the code, the commit history and the audit trail disagree, this file says which one to trust.
It records things that are true today. It is not a task list, and it does not replace the audit
reports in `docs/AUDIT_2026-12-06.md`.

## Two commit labels on `main` do not match their content (7 December 2026)

Neither commit is rewritten. Rewriting `main` would invalidate every clone and every sha already
cited in PRs, reports and reviews, so the correction lives here instead.

| Commit | Label says | What the diff actually contains |
| --- | --- | --- |
| `c50c23ba` | `fix(moderation): show report sent only when the server accepted it (H75) (#340)` | H116: `ui/components/UserProfileTopCornerWidget.kt`, `ui/text/ModelCopyText.kt`, `ui/text/AgencyLevelTextTest.kt` |
| `3d93d370` | `fix(profile): no invented rank when the profile has no level (H116) (#342)` | nothing - empty commit, no files |

Cause: the H75 branch was force-pushed from a checkout that was sitting on the H116 branch, so the
H75 branch was overwritten with H116's tree. #340 therefore merged H116's content under an H75
label, and #342 then merged the same tree a second time as an empty commit.

**Read this:** H75 - the live-stream report dialog announcing "report sent" without waiting for the
server's answer - was **not** fixed by `c50c23ba`. H116 - the profile showing an invented rank when
there is no level - **was** fixed, by that commit.

Anyone checking whether H75 is on `main` must read `ui/components/LiveStreamReportDialog.kt`. Its
`onSubmitReport` parameter is a `Unit`-returning callback and its submit handler sets
`isSubmittedSuccess` in the same frame it fires the call, so the dialog still cannot learn the
outcome. The log will not tell you this; the file will.

The real H75 fix merged as `d9c3d6ae` (#353): `onSubmitReport` is now a suspend function returning
`Boolean`, the dialog shows the sent card only when that answer is true, and it shows a failure line
and keeps the dialog open when it is not. `c50c23ba` still carries H116's content.

## Stream chat shows no level badge until a server stamps one (7 December 2026)

H78 removed a `Lv.7` badge that every chat message carried for its sender, whatever that sender's level was. The pill now renders a level only when the message document carries `senderLevel`, and nothing writes that field today, so no chat message shows a level.

**Required server change:** the message write must move server-side, or gain a Firestore trigger, stamping `senderLevel` from the account's badge level. The badge returns when that exists.

Why the client does not stamp it: there is no server record of an account's level today - the user document has no level field, and the app's only level function is a points-derived tier with localized titles in a UI screen. A client stamping its own level is a claim a modified client can set to anything, and a second copy of the level thresholds would be a second source of truth.

## Server changes these client fixes wait on (7 December 2026)

Several fixes stop the client asserting something it cannot know. In each case the value returns
when the server publishes it; none of them is filled in with a client-side default in the meantime.

| Finding | What the client does now | What the server has to do |
| --- | --- | --- |
| H75 | shows "report sent" only when `onSubmitReport` returns true | the report endpoint behind `BackendPlatformApi.reportStream` must return an id and a non-2xx on failure; a missing id counts as not submitted |
| H78 | renders no level pill at all (see the section above) | stamp `senderLevel` from the account's badge level when the message is written |
| H79 | shows a latency badge only when the caller passes a measured value | hand the connecting banner a measured round-trip time; nothing measures one during call setup today |
| H82 | every reason row sends a stable token (`ReportReasons.ALL`) instead of its translated label | the report handler must validate `reason` against that closed token set and reject an unknown value, so a client sending a label fails loudly instead of filing an unmatchable report. Reports already stored with a label are not repaired by this |
| H68 | the model is one named client constant (`AiTranslationService.DEFAULT_MODEL_NAME`) and a translation that fails, comes back empty, or comes back unchanged is a failure carrying its reason - never the original text dressed as a translation | add `aiTranslationModel` to `GET /api/config/flags` and read it in the repository, then pass it into `AiTranslationService`; the privacy notice on the translate button and the policy line for third-party AI processing of message text are separate, both outside the AI service file |
| H86 / H57 | the share sheet hands out `LiveStreamRoom.shareUrl` and nothing else, and says the link is unavailable when it is null | the live-rooms payload must populate `shareUrl` with the canonical https link for each room |
| H88 | the category pill counts the rooms the list shows, not the lobby | the live-rooms endpoint should return a per-category count for the whole lobby, so the pill can advertise its real size |
| H91 | the VIP sticker set carries no client-authored tier label and is offered only when the caller passes an active subscription; `LiveStreamScreen` passes `AyerViewModel.subscriptionStatus`, the server's own value | there is no send endpoint to change: stream chat is written straight to Firestore, so the only control is the message create rule at `firestore.rules:283-291`, which has to reject entitlement-tagged text from accounts without the entitlement. That rule is a separate item |
| H97 | draws the elapsed timer only from a server-sent start time, and draws none when `startedAtEstimated` is true | already satisfied: the payload sends `startedAtMs`, ISO `startedAt` and `startedAtEstimated` |

A reader checking any row above should read the named client file, not this table: the table says
what the client refuses to invent, and the file says what it renders today.
