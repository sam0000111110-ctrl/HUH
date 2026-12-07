# docs/legal: drafts for the owner's review

Status: **drafts. Nothing here is published or hosted. None of it is legal advice.** Have a lawyer in your jurisdiction read every file before it goes live.

| File | What it is |
|---|---|
| `privacy-policy.md` | Privacy policy written from the code, each claim with the file or route behind it |
| `terms-of-service.md` | Terms of service: coins, purchases, gifts, boosts, paid media, calls, streams, conduct, suspension, and the no-cash-out statement |
| `account-deletion-page.md` | The public deletion page Google Play requires, with the exact in-app path |
| `data-safety-answer-sheet.md` | Each Play Data Safety question mapped to the code evidence |
| `privacy-policy.template.md` | Older empty template, kept for history |

The `[evidence: ...]` notes are for checking and are removed from the published copies.

## Placeholders to fill (none of these exist yet)
`[[LEGAL ENTITY NAME]]`, `[[REGISTERED ADDRESS]]`, `[[PRIVACY EMAIL]]`, `[[SUPPORT EMAIL]]`, `[[DOMAIN]]`, `[[JURISDICTION]]`, `[[COURTS / ARBITRATION]]`, `[[DATE]]`, `[[HOSTING PROVIDER AND REGION]]`, the moderation provider name.

## Decisions only the owner can make (also marked in the files)
1. What happens to the coin balance of a banned account, and the statement that coins are lost on account deletion (the code does neither on its own).
2. Content rules and the adult-content line (affects Play content rating too).
3. Whether to declare data as "shared" for service providers (Play allows not to) and which moderation provider is wired, because its retention terms decide the frame answer.
4. A retention period for the under-18 device record (`underage_device_locks`), which has none today.
5. Whether the VIP subscription paragraph stays (it is closed until created in Play Console).
6. Message translation sends private chat text, including the other person's words, to Google Gemini
   with no notice to the sender and no opt-out (`ai/AiTranslationService.kt`). The policy now says so.
   Whether to keep the feature as it is, tell the sender, or add a switch is the owner's call.

## Gates before anything is published
- **The retention purge must be switched on in production** (`RETENTION_PURGE_ENABLED`, dry run read first, `docs/RETENTION.md`). It ships off. Until then the retention periods in the policy are commitments, not what is running.
- The 14-day backup claim is a cloud project setting. Confirm it there.
- A real inbox must exist for the privacy email and the no-app deletion path (`docs/account-deletion.md` G7).
- If withdrawals or agencies are ever switched on (`PAYOUTS_ENABLED`, `AGENCIES_ENABLED`), update all four drafts first.
- The translate affordance must carry its one-line notice in the app before the policy is published
  (H68): the policy discloses that a message is sent to Google Gemini, so the app has to say so where
  the user taps it.

## What was not verified
This pass checked the claims against the code named in each row. It did not verify what a third-party provider does with data once it receives it (Google, LiveKit, the moderation provider), nor any behaviour on a real device or host.
