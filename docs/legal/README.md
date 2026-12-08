# docs/legal: the pages and the console answers, written from the code

Status: **drafts for the owner's review. Nothing here is published or hosted, and none of it is legal advice.** A lawyer in the operator's jurisdiction should read the three public pages before they go live.

| File | What it is | Publishable |
|---|---|---|
| `privacy-policy.md` | The privacy policy | yes, once the placeholders are filled |
| `terms-of-service.md` | Terms of service: coins, purchases, gifts, boosts, paid media, calls, streams, conduct, suspension, no cash-out | yes, once the placeholders are filled |
| `account-deletion-page.md` | The public deletion page Play requires | yes, once the placeholders are filled and it is hosted |
| `data-safety-answer-sheet.md` | The Data safety form, in the order the form asks it | no, this is for the console |
| `content-rating-and-declarations.md` | Content rating answers, the two foreground service declarations, the full-screen intent declaration, and the rest of App content | no, this is for the console |
| `evidence-notes.md` | File and line behind every statement in the three public pages | no, for checking only |
| `owner-facts-needed.md` | Every fact only the owner can supply, and every decision the code does not make | no, it is the checklist |
| `privacy-policy.template.md` | The first empty template, kept for history | no |

## Revision 2, after the owner's decisions

1. Deletion now states that the sign-in record is deleted, not closed: the pages say so and the answer sheet records the decision. The route change that makes it true has since landed (`deleteAuthUserForDeletedAccount`).
2. The profile is described as emptied rather than deleted, after #565 anonymises the document.
3. One copy of each document: `docs/privacy-policy.md`, `docs/data-safety.md` and `docs/PLAY_DATA_SAFETY.md` are gone, `web/privacy.html` and `web/delete-account.html` are pointer pages, and the docs that linked to the old paths were updated.
4. The content rating answers sexual content as Yes, names the report and block paths that exist, and states the unmoderated private chat image gap in the open questions.

## What changed in this pass, and why

Read from `main` at `a78350e`. The code won wherever it disagreed with the earlier drafts.

- **The broadcaster is now told about camera sampling.** The app shows a sentence before going live and records the answer, and the sampler refuses to start without it. The earlier drafts said no notice existed. That gap is closed in the code, so the policy states the notice and the terms describe the automated check as something the user agreed to.
- **Two foreground services, not one.** Calls and live broadcasts each declare `microphone|camera`. `PLAY_CONSOLE_FACTS.md` described one service; both are now declared, and the stream service is noted as being behind a switch that ships off.
- **The phone number is collected.** It is optional, typed in the profile, stored on the server, shown to administrators and cleared on deletion. It was missing from both the policy and the Data safety answers, and Play has a data type for it.
- **The deletion URL is still a placeholder, and it is the one thing that blocks submission.** Play will not accept the form without a working privacy policy URL and deletion URL, and there is no domain yet.
- **Deletion disables the sign-in record rather than erasing it.** The code disables the account and revokes sessions and never deletes the Firebase user. The page says "sign-in is closed" rather than claiming the record is gone, and the open question is written down.
- **The 14-day backup figure now has a source in the repository** (`deploy/backup.sh`), and it covers the database dump only.
- **Features that ship off are described as off**: withdrawals, agencies, paid media, paid video, missions, the VIP subscription.
- **The sign-in record is deleted, not closed.** The owner decided on 8 Dec 2026 that disabling the Firebase user is not enough for Play, so the pages say the record is deleted. The route does that now: `DELETE /api/account` calls `deleteAuthUserForDeletedAccount`, and a failure falls back to the old disable-and-revoke instead of failing the request.
- **The profile document is emptied rather than removed**, after #565: name, photo, bio, country and phone number go, and the empty document stays so reports and records that point at it still resolve. The pages say that instead of claiming the profile is deleted.
- **One copy of each document.** The older copies at `docs/privacy-policy.md`, `docs/data-safety.md`, `docs/PLAY_DATA_SAFETY.md` are deleted, `web/privacy.html` and `web/delete-account.html` are now pointer pages that name this directory as the source, and the docs that linked to the old paths were updated in the same change.

## Publication gate (owner, 8 Dec 2026)

The pages are published exactly as written, with no "coming soon" or "not enforced yet" qualifier in the public text. Publication was gated on the account-deletion change being on `main`, and that condition is met now: `DELETE /api/account` deletes the Firebase sign-in record (`backend/src/accountAuthDeletion.js:33`). What remains before anything is hosted is the owner's to do: fill `owner-facts-needed.md`, turn the retention purge on, and decide to publish.

## Before anything is published

1. Fill `owner-facts-needed.md`. The three that block Play are the domain, the privacy email and the legal entity.
2. Turn the retention purge on in production (`docs/RETENTION.md`), or keep the sentence that says the periods are not enforced yet.
3. Confirm an off-box copy of the database dump runs.
4. Answer the open questions in section 5 of `data-safety-answer-sheet.md`, above all the moderation provider's retention terms.
5. Have a lawyer read the three public pages.

## What this pass did not verify

What Google, LiveKit and the moderation provider do with data after they receive it, and any behaviour on a real device or host. Those are marked as open questions rather than answered. The Data safety Shared column is left **Conditional** for the moderation provider for that reason: whether a transfer counts as sharing depends on the recipient's role, the code supports three providers, and which one production runs is a deployment fact. LiveKit's role is settled by its own addendum.
