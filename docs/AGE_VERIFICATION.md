# Age verification (18+): decision record

Decision (Sam, 2026-12-05, WhatsApp): age verification is manual. The user enters a date of birth and confirms it. No ID document, no selfie, no paid ID-check provider.

What the code does today (read on main c7339fa):
- The app collects date of birth and accepted terms/privacy timestamps and posts them to `POST /api/age-verification/submit`.
- The backend computes the age. Under 18 is stored as `REJECTED_UNDERAGE` immediately.
- Anyone 18 or over is stored as `PENDING_REVIEW` and `ageVerified` stays false until an admin approves in the admin queue (`/api/admin/age-verifications`, `.../review`).
- `ageVerificationProvider` is an optional injection point in `server.js` and defaults to `null`. Nothing in the repo configures a provider, and no ID image upload exists. It stays unused; nothing should be built that depends on it.

Open question for Sam (not decided here): after the user enters an adult date of birth, should they be approved automatically (pure self-declaration), or wait in the admin queue as they do now? Today they wait. Switching to automatic approval is a small backend change behind a flag, off by default, but it changes who can use the app on day one and what the privacy policy and Play age declaration must say.

Policy and store consistency: `docs/legal/privacy-policy.md`, `docs/legal/data-safety-answer-sheet.md` and the Play target-audience answer must say "self-declared date of birth, no identity document collected". A self-declared age is not proof of age; keep the report, block and admin ban tools as the backstop.
