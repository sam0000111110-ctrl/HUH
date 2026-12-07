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

The real H75 fix is its own PR. When it merges, its commit message describes what it fixes and
nothing else, and this table gets a line pointing at it.

## Stream chat shows no level badge until a server stamps one (7 December 2026)

H78 removed a `Lv.7` badge that every chat message carried for its sender, whatever that sender's level was. The pill now renders a level only when the message document carries `senderLevel`, and nothing writes that field today, so no chat message shows a level.

**Required server change:** the message write must move server-side, or gain a Firestore trigger, stamping `senderLevel` from the account's badge level. The badge returns when that exists.

Why the client does not stamp it: there is no server record of an account's level today - the user document has no level field, and the app's only level function is a points-derived tier with localized titles in a UI screen. A client stamping its own level is a claim a modified client can set to anything, and a second copy of the level thresholds would be a second source of truth.
